// Usage: node.exe host.js <map.brk> <port>   (run from the HostServer folder)
const checkAuth = require('node-hill/dist/src/api/checkAuth')
const Game = require('node-hill/dist/src/class/Game').default
const Outfit = require('node-hill/dist/src/class/Outfit').default
const AssetDownloader = require('node-hill/dist/src/class/AssetDownloader').default
const nh = require('node-hill')
const Vector3 = require('node-hill/dist/src/class/Vector3').default
const Tool = require('node-hill/dist/src/class/Tool').default
const Brick = require('node-hill/dist/src/class/Brick').default
const PacketBuilder = require('node-hill/dist/src/net/PacketBuilder').default
const luaScripts = require('./lua')

const SUPABASE_URL = process.env.BRIKSY_URL || 'https://hxfwdrqicsfhfttgzagi.supabase.co'
const SUPABASE_KEY = 'sb_publishable_iHlQ8e2mu_C-rPXuyU2ZXg_E3xqJNW5'
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const FACE = /^[a-z0-9_]{1,40}$/

async function isAdmin(key) {
    try {
        const res = await fetch(SUPABASE_URL + '/rest/v1/rpc/is_game_admin', {
            method: 'POST',
            headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ key }),
            signal: AbortSignal.timeout(8000)
        })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        return (await res.json()) === true
    } catch (err) {
        console.log('Could not check the admin list:', err.message)
        return false
    }
}

async function getProfile(key) {
    try {
        const res = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_player', {
            method: 'POST',
            headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ key }),
            signal: AbortSignal.timeout(8000)
        })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        return (await res.json())[0]
    } catch (err) {
        console.log('Could not load the player profile:', err.message)
    }
}

async function getTShirt(key) {
    try {
        const res = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_tshirt', {
            method: 'POST',
            headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ key }),
            signal: AbortSignal.timeout(8000)
        })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const id = await res.json()
        return UUID.test(id) ? 'ts_' + id.replace(/-/g, '') : null
    } catch (err) {
        console.log('Could not load the T-shirt:', err.message)
        return null
    }
}

// This game client reads T-shirts from packet "T" (node-hill's outfit.tshirt uses another one)
const tshirts = new Map()
function sendTShirt(player, socket) {
    const packet = new PacketBuilder('Figure').write('uint32', player.netId)
    packet.idString += 'T'
    packet.write('string', tshirts.get(player.userId))
    return socket ? packet.send(socket) : packet.broadcast()
}

// Guests (not signed in) always use this avatar
const GUEST = {
    head: '#ffffff', torso: '#808080',
    left_arm: '#000000', right_arm: '#000000',
    left_leg: '#000000', right_leg: '#000000',
    face: 'defaultface'
}

// The client sends the secret game key; it is turned into the account name and avatar
const profiles = new Map()
const admins = new Set()
const keys = new Map() // used to tell friends who is playing
const original = checkAuth.default
checkAuth.default = async (socket, reader) => {
    const key = reader.readStringNT()
    reader.readOffset = 1
    const user = await original(socket, reader)
    if (typeof user !== 'object' || !UUID.test(key)) return user
    const profile = await getProfile(key)
    if (!profile) return user
    user.userId = parseInt(key.slice(0, 7), 16) + 100000
    user.username = profile.username
    profiles.set(user.userId, profile)
    keys.set(user.userId, key)
    const shirt = await getTShirt(key)
    if (shirt) tshirts.set(user.userId, shirt)
    else tshirts.delete(user.userId)
    if (await isAdmin(key)) admins.add(user.userId)
    else admins.delete(user.userId)
    return user
}

// A dedicated server has no website tab keeping it listed: dedicated.key (downloaded
// from the website) tells it which listing is its own. Never share that file.
function listing() {
    if (process.env.BRIKSY_SERVER && process.env.BRIKSY_KEY) return process.env
    try {
        const saved = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'dedicated.key'), 'utf8'))
        console.log('[Listing] Using dedicated.key')
        return { BRIKSY_SERVER: saved.server, BRIKSY_KEY: saved.key }
    } catch (err) {
        if (err.code !== 'ENOENT') console.log('[Listing] dedicated.key could not be read:', err.message)
        return {}
    }
}

// Tells the website how many players are in this server, which also keeps it listed
const { BRIKSY_SERVER, BRIKSY_KEY } = listing()
if (UUID.test(BRIKSY_SERVER) && UUID.test(BRIKSY_KEY)) {
    const report = () => fetch(SUPABASE_URL + '/rest/v1/rpc/set_player_count', {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ server_id: BRIKSY_SERVER, key: BRIKSY_KEY, player_count: Game.players.length }),
        signal: AbortSignal.timeout(8000)
    }).then(async (res) => {
        if (res.ok && (await res.text()).trim() === 'false') console.log('[Listing] This server is no longer in the website list. Host it again from the website.')
    }).catch((err) => console.log('Could not report the player count:', err.message))
    const reportPlayers = () => fetch(SUPABASE_URL + '/rest/v1/rpc/set_server_players', {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ server_id: BRIKSY_SERVER, key: BRIKSY_KEY, player_keys: Game.players.map((p) => keys.get(p.userId)).filter(Boolean) }),
        signal: AbortSignal.timeout(8000)
    }).catch((err) => console.log('Could not report who is playing:', err.message))
    setInterval(reportPlayers, 20000)
    Game.on('playerJoin', () => setTimeout(reportPlayers, 500))
    Game.on('playerLeave', () => setTimeout(reportPlayers, 500))

    // Sent again now and then, in case the server was not listed yet
    const fingerprint = require('./integrity')()
    // Prints the result of the check, so a server shown as UNVERIFIED can be fixed
    let lastResult = ''
    const say = (result) => {
        if (result !== lastResult) console.log('[Server check] ' + result)
        lastResult = result
    }
    const reportBuild = () => fetch(SUPABASE_URL + '/rest/v1/rpc/set_server_build', {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ server_id: BRIKSY_SERVER, key: BRIKSY_KEY, fingerprint }),
        signal: AbortSignal.timeout(8000)
    }).then(async (res) => {
        const answer = (await res.text()).trim()
        if (!res.ok) say(`FAILED: Supabase answered ${res.status} ${answer}`)
        else if (answer !== 'true') say('FAILED: this server is not in the list under your account')
        else say('OK: sent to the website')
    }).catch((err) => say('FAILED: ' + err.message))
    reportBuild()
    setInterval(reportBuild, 30000)
    setInterval(report, 20000)
    Game.on('playerJoin', () => setTimeout(report, 500))
    Game.on('playerLeave', () => setTimeout(report, 500))
    setTimeout(report, 2000)
}

if (!UUID.test(BRIKSY_SERVER) || !UUID.test(BRIKSY_KEY)) {
    console.log('[Server check] Not linked to a website listing, so nothing is reported.')
}

Game.MOTD = '[#14d8ff][NOTICE]: Welcome to Briksy!'

Game.on('playerJoin', (p) => {
    p.loadAvatar = false
    p.isAdmin = admins.has(p.userId)
    const c = profiles.get(p.userId) || GUEST // no account: everyone gets the same look
    const outfit = new Outfit()
    outfit
        .head(c.head).torso(c.torso)
        .leftArm(c.left_arm).rightArm(c.right_arm)
        .leftLeg(c.left_leg).rightLeg(c.right_leg)
    // Faces are files that every client already has, so no download is needed
    let face = c.face && FACE.test(c.face) ? c.face : 'briksy_classic'
    if (face === 'dafaultface') face = 'defaultface' // old typo saved in some profiles
    console.log(`[Avatar] ${p.username}: face "${face}" (${profiles.has(p.userId) ? 'saved in account: ' + JSON.stringify(c.face) : 'no account, guest look'})`)
    AssetDownloader.cache[face] = { texture: face }
    outfit.face(face)
    p.assets.face = face
    Object.assign(p.colors, outfit.colors)
    p.once('initialSpawn', () => p.setOutfit(outfit).catch(console.error))
    // Sent once the figures exist on every screen: the newcomer's shirt to all, the others' to the newcomer
    p.once('initialSpawn', () => setTimeout(() => {
        if (!Game.players.includes(p)) return
        if (tshirts.has(p.userId)) Promise.resolve(sendTShirt(p)).catch(console.error)
        for (const other of Game.players) {
            if (other !== p && tshirts.has(other.userId)) Promise.resolve(sendTShirt(other, p.socket)).catch(console.error)
        }
    }, 1500))
})

const [map = 'example.brk', port = '42480'] = process.argv.slice(2)

require('./admin')(Game, Vector3)
const sync = require('./sync')(Game, Vector3, './maps/' + map)

// The map's Lua script starts once the bricks are loaded
Game.once('scriptsLoaded', () => {
    try {
        const source = luaScripts.readScript('./maps/' + map)
        if (source) luaScripts.start(source, Game, Vector3, Tool, Brick, sync)
    } catch (err) {
        console.log('Could not run the map script:', err.message)
    }
})

nh.startServer({
    hostKey: '',
    gameId: 478,
    port: Number(port),
    ip: '0.0.0.0',
    local: true,
    cli: false,
    mapDirectory: './maps/',
    map,
    scripts: './user_scripts',
    disabledCoreScripts: ['admin.js'], // local mode would make EVERY player an admin
    modules: []
})
