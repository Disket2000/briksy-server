// Multiplayer extras for the Love2D client: synced ODE physics and ClockTime.
// One connected client (the "owner") simulates loose bricks; this server relays them.
const fs = require('fs')
const packetHandler = require('node-hill/dist/src/net/packetHandler')
const PacketBuilder = require('node-hill/dist/src/net/PacketBuilder').default

const STATE = 30, CONTROL = 31, ENTRY = 30, PER_PACKET = 32

// node-hill misreads a packet that arrives split in two pieces (and can then ban the player),
// so whole packets are put together here before it sees them.
function fixFraming() {
    const original = packetHandler.default
    const headerSize = (b) => (b & 1 ? 1 : b & 2 ? 2 : b & 4 ? 3 : 4)
    packetHandler.default = (socket, data) => {
        socket._buffered = socket._buffered ? Buffer.concat([socket._buffered, data]) : data
        socket._chunk.clear()
        let buf = socket._buffered
        while (buf.length) {
            const head = headerSize(buf[0])
            if (buf.length < head) break
            const size = head === 1 ? buf[0] >> 1
                : head === 2 ? (buf.readUInt16LE(0) >> 2) + 0x80
                : head === 3 ? (buf[2] << 13) + (buf[1] << 5) + (buf[0] >> 3) + 0x4080
                : buf.readUInt32LE(0) / 8 + 0x204080
            // Client packets are tiny. Anything bigger is handed over so node-hill can reject it
            if (!(size >= 1 && size <= 1000)) {
                socket._buffered = null
                return socket.destroy()
            }
            if (buf.length < head + size) break
            const frame = Buffer.from(buf.subarray(0, head + size))
            buf = buf.subarray(head + size)
            socket._chunk.recieve = frame
            original(socket, frame).catch(console.error)
        }
        socket._buffered = buf.length ? Buffer.from(buf) : null
        return Promise.resolve()
    }
}

// ">CLOCK 14.5" is written by the new Workshop. Older programs ignore the line.
function readClock(path) {
    try {
        const match = fs.readFileSync(path, 'utf8').match(/^>CLOCK\s+([\d.]+)/m)
        const hours = match && Number(match[1])
        return Number.isFinite(hours) && match ? hours % 24 : null
    } catch (err) {
        return null
    }
}

module.exports = (Game, Vector3, mapPath) => {
    fixFraming()
    // The new client sends its own packet numbers (30 and 31)
    Game.banNonClientTraffic = false

    const clients = new Map() // player -> { physics }
    const states = new Map() // brick id -> 30 byte entry
    const loose = new Set() // unanchored by scripts
    const homes = new Map() // brick id -> position before it got loose
    const welds = new Map() // group id -> Set of brick ids
    const weldOf = new Map() // brick id -> group id
    const motors = new Map() // motor id -> { kind, a, b, c, d, start, paused, members: [{ id, x, y, z }] }
    const motorOf = new Map() // brick id -> motor id
    let nextWeld = 0, nextMotor = 0
    let owner = null
    let gravity = null
    let clock = readClock(mapPath)

    const done = (promise) => promise && promise.catch && promise.catch((err) => console.log('Sync:', err.message || err))
    const send = (player, packet) => {
        if (player.socket && !player.socket.destroyed) done(packet.send(player.socket))
    }
    const control = (sub) => new PacketBuilder(CONTROL).write('uint8', sub)
    const toAll = (build) => { for (const player of clients.keys()) send(player, build()) }
    const toOwner = (build) => { if (owner) send(owner, build()) }

    let index = new Map()
    const brickById = (id) => {
        let brick = index.get(id)
        if (!brick || brick.destroyed) {
            index = new Map(Game.world.bricks.map((b) => [b.netId, b]))
            brick = index.get(id)
        }
        return brick
    }
    const remember = (brick) => {
        if (!homes.has(brick.netId)) homes.set(brick.netId, { x: brick.position.x, y: brick.position.y, z: brick.position.z })
    }

    const statePacket = (entries) => {
        const packet = new PacketBuilder(STATE)
        packet.write('uint8', entries.length)
        for (const entry of entries) packet.buffer.writeBuffer(entry)
        return packet
    }
    const idList = (sub, ids) => {
        const packet = control(sub).write('uint32', ids.length)
        for (const id of ids) packet.write('uint32', id)
        return packet
    }

    const seconds = () => Date.now() / 1000

    const weldPacket = (gid) => {
        const ids = [...(welds.get(gid) || [])]
        const packet = control(8).write('uint32', gid)
        packet.buffer.writeUInt16LE(ids.length)
        for (const id of ids) packet.write('uint32', id)
        return packet
    }
    const groupOf = (brick) => {
        const set = welds.get(weldOf.get(brick.netId))
        return set ? [...set].map(brickById).filter(Boolean) : [brick]
    }

    const motorPacket = (mid) => {
        const motor = motors.get(mid)
        const packet = control(7).write('uint32', mid)
        if (!motor) return packet.write('uint8', 0)
        packet.write('uint8', motor.kind).write('uint8', motor.paused !== null ? 1 : 0)
            .write('float', motor.paused !== null ? motor.paused : seconds() - motor.start)
        for (const v of [motor.a, motor.b, motor.c, motor.d]) packet.write('float', v)
        packet.buffer.writeUInt16LE(motor.members.length)
        for (const m of motor.members) packet.write('uint32', m.id).write('float', m.x).write('float', m.y).write('float', m.z)
        return packet
    }

    // Where a motor has a member right now (same math as the client)
    const motorPose = (motor, member, brick) => {
        const t = motor.paused !== null ? motor.paused : seconds() - motor.start
        if (motor.kind === 1) {
            const angle = ((motor.a * t) % 360) * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
            const dx = member.x + brick.scale.x / 2 - motor.px, dy = member.y + brick.scale.y / 2 - motor.py
            return { x: motor.px + c * dx + s * dy - brick.scale.x / 2, y: motor.py - s * dx + c * dy - brick.scale.y / 2, z: member.z }
        }
        const p = (t / Math.max(motor.d, 0.05)) % 2, f = p < 1 ? p : 2 - p
        return { x: member.x + motor.a * f, y: member.y + motor.b * f, z: member.z + motor.c * f }
    }

    // toHome: the bricks go back to where the motor started. Otherwise they stay (they are about to fall)
    const dropMotor = (mid, toHome) => {
        const motor = motors.get(mid)
        if (!motor) return
        motors.delete(mid)
        for (const member of motor.members) {
            motorOf.delete(member.id)
            const brick = brickById(member.id)
            if (!brick) continue
            if (toHome) Object.assign(brick.position, { x: member.x, y: member.y, z: member.z })
            else homes.set(member.id, { x: member.x, y: member.y, z: member.z })
        }
        if (toHome) toAll(() => motorPacket(mid))
    }
    const dropMotorsOf = (bricks, toHome) => {
        for (const brick of bricks) if (motorOf.has(brick.netId)) dropMotor(motorOf.get(brick.netId), toHome)
    }

    setInterval(() => {
        for (const motor of motors.values()) {
            if (motor.paused !== null) continue
            for (const member of motor.members) {
                const brick = brickById(member.id)
                if (brick) Object.assign(brick.position, motorPose(motor, member, brick))
            }
        }
    }, 100).unref()

    const unweld = (brick) => {
        const gid = weldOf.get(brick.netId)
        const set = welds.get(gid)
        if (!set) return
        set.delete(brick.netId)
        weldOf.delete(brick.netId)
        if (set.size < 2) {
            for (const id of set) weldOf.delete(id)
            welds.delete(gid)
        }
        toAll(() => weldPacket(gid))
    }

    const weld = (list) => {
        const ids = new Set()
        for (const brick of list) for (const member of groupOf(brick)) ids.add(member.netId)
        if (ids.size < 2) return
        if (ids.size > 100) throw new Error('a weld group can have 100 bricks at most')
        for (const brick of list) {
            const old = weldOf.get(brick.netId)
            if (old !== undefined && welds.delete(old)) toAll(() => weldPacket(old))
        }
        const gid = ++nextWeld
        welds.set(gid, ids)
        for (const id of ids) weldOf.set(id, gid)
        toAll(() => weldPacket(gid))
    }

    // kind 1 = spin (a = degrees per second), 2 = piston (a b c = travel, d = seconds)
    const motorize = (brick, kind, a, b, c, d) => {
        const group = [brick, ...groupOf(brick).filter((m) => m !== brick)]
        dropMotorsOf(group, true)
        if ([...motorOf.keys()].length + group.length > 200) throw new Error('too many bricks with motors')
        for (const member of group) if (homes.has(member.netId)) anchor(member)
        const mid = ++nextMotor
        motors.set(mid, {
            kind, a, b, c, d, start: seconds(), paused: null,
            px: brick.position.x + brick.scale.x / 2, py: brick.position.y + brick.scale.y / 2,
            members: group.map((m) => ({ id: m.netId, x: m.position.x, y: m.position.y, z: m.position.z }))
        })
        for (const member of group) motorOf.set(member.netId, mid)
        toAll(() => motorPacket(mid))
    }

    const stopMotor = (brick) => {
        const mid = motorOf.get(brick.netId)
        const motor = motors.get(mid)
        if (!motor || motor.paused !== null) return
        motor.paused = seconds() - motor.start
        for (const member of motor.members) {
            const b = brickById(member.id)
            if (b) Object.assign(b.position, motorPose(motor, member, b))
        }
        toAll(() => motorPacket(mid))
    }

    const chooseOwner = () => {
        if (owner && clients.has(owner)) return
        owner = null
        for (const [player, info] of clients) {
            if (info.physics) { owner = player; break }
        }
        if (!owner) return
        send(owner, control(1).write('uint8', 1))
        if (loose.size) send(owner, idList(2, [...loose]))
        // Where the previous owner left everything
        const all = [...states.values()]
        for (let i = 0; i < all.length; i += PER_PACKET) send(owner, statePacket(all.slice(i, i + PER_PACKET)))
    }

    const join = (player, physics) => {
        if (clients.has(player)) return
        clients.set(player, { physics })
        for (const gid of welds.keys()) send(player, weldPacket(gid))
        for (const mid of motors.keys()) send(player, motorPacket(mid))
        if (owner) {
            send(player, control(1).write('uint8', 0))
            const all = [...states.values()]
            for (let i = 0; i < all.length; i += PER_PACKET) send(player, statePacket(all.slice(i, i + PER_PACKET)))
        } else chooseOwner()
        if (gravity !== null) send(player, control(6).write('float', gravity))
    }

    const receive = (player, buffer) => {
        if (player !== owner) return
        const count = buffer.readUInt8(1)
        if (count > PER_PACKET || buffer.length !== 2 + count * ENTRY) return
        const entries = []
        for (let i = 0; i < count; i++) {
            const entry = Buffer.from(buffer.subarray(2 + i * ENTRY, 2 + (i + 1) * ENTRY))
            const id = entry.readUInt32LE(0)
            const brick = brickById(id)
            const x = entry.readFloatLE(4), y = entry.readFloatLE(8), z = entry.readFloatLE(12)
            if (!brick || ![x, y, z].every(Number.isFinite)) continue
            remember(brick)
            // Scripts, clicks and touching follow the brick where it really is
            brick.position.x = x - brick.scale.x / 2
            brick.position.y = y - brick.scale.y / 2
            brick.position.z = z - brick.scale.z / 2
            if (z < -500) states.delete(id)
            else states.set(id, entry)
            entries.push(entry)
        }
        if (!entries.length) return
        const packet = statePacket(entries)
        const bytes = packet.transformPacket()
        for (const other of clients.keys()) {
            if (other !== player && !other.socket.destroyed) other.socket.write(bytes)
        }
    }

    Game.on('newPacket', ({ packetId, player, buffer }) => {
        if (!player) return
        try {
            if (packetId === CONTROL && buffer.readUInt8(1) === 1) join(player, buffer.readUInt8(2) === 1)
            else if (packetId === STATE) receive(player, buffer)
        } catch (err) {
            console.log('Sync: bad packet from', player.username, err.message)
        }
    })

    const environment = (player, kind, value) => {
        const packet = new PacketBuilder('PlayerModification').write('string', kind)
        if (value !== undefined) packet.write('float', value)
        send(player, packet)
    }
    Game.on('playerJoin', (player) => player.once('initialSpawn', () => setTimeout(() => {
        if (!Game.players.includes(player)) return
        // Older clients ignore both messages
        environment(player, 'briksySync')
        if (clock !== null) environment(player, 'briksyClock', clock)
    }, 500)))
    Game.on('playerLeave', (player) => {
        clients.delete(player)
        if (player === owner) { owner = null; chooseOwner() }
    })

    const forget = (brick) => {
        dropMotorsOf([brick], true)
        unweld(brick)
        states.delete(brick.netId)
        homes.delete(brick.netId)
        loose.delete(brick.netId)
    }

    const anchorOne = (brick) => {
        const id = brick.netId
        const home = homes.get(id)
        if (!home) return
        brick.position.x = home.x
        brick.position.y = home.y
        brick.position.z = home.z
        toAll(() => control(3).write('uint32', id).write('float', home.x).write('float', home.y).write('float', home.z))
        states.delete(id)
        homes.delete(id)
        loose.delete(id)
    }
    // Anchors the whole welded group and takes it off its motor
    function anchor(brick) {
        const group = groupOf(brick)
        dropMotorsOf(group, true)
        group.forEach(anchorOne)
    }

    // Marks a whole welded group as loose
    const release = (brick) => {
        const group = groupOf(brick)
        dropMotorsOf(group, false)
        for (const member of group) {
            remember(member)
            loose.add(member.netId)
        }
        return group.map((m) => m.netId)
    }

    return {
        forget,
        anchor,
        weld,
        unweld,
        spin(brick, degrees) { motorize(brick, 1, degrees, 0, 0, 0) },
        piston(brick, x, y, z, time) { motorize(brick, 2, x, y, z, time) },
        stopMotor,
        unanchor(brick) {
            const ids = release(brick)
            toOwner(() => idList(2, ids))
        },
        push(brick, x, y, z) {
            release(brick)
            toOwner(() => control(4).write('uint32', brick.netId).write('float', x).write('float', y).write('float', z))
        },
        explode(x, y, z, radius, power, breakMap) {
            if (breakMap) {
                for (const brick of [...Game.world.bricks]) {
                    const dx = brick.position.x + brick.scale.x / 2 - x
                    const dy = brick.position.y + brick.scale.y / 2 - y
                    const dz = brick.position.z + brick.scale.z / 2 - z
                    if (brick.collision === false || Math.hypot(dx, dy, dz) > radius) continue
                    // Explosions break welds and motors
                    unweld(brick)
                    if (motorOf.has(brick.netId)) dropMotor(motorOf.get(brick.netId), false)
                    remember(brick)
                }
            }
            toOwner(() => control(5).write('float', x).write('float', y).write('float', z)
                .write('float', radius).write('float', power).write('uint8', breakMap ? 1 : 0))
        },
        gravity(value) {
            gravity = value
            toAll(() => control(6).write('float', value))
        },
        reset() {
            for (const mid of [...motors.keys()]) dropMotor(mid, true)
            for (const id of [...homes.keys()]) {
                const brick = brickById(id)
                if (brick) anchorOne(brick)
            }
            loose.clear()
        },
        setClock(hours) {
            clock = ((hours % 24) + 24) % 24
            for (const player of Game.players) environment(player, 'briksyClock', clock)
        },
        get clock() { return clock === null ? 14 : clock }
    }
}
