// Chat commands for website admins (the accounts listed in map_moderators).
module.exports = (Game, Vector3) => {
    const HELP = [
        '/announce text - big message for everyone',
        '/kick name    /kill name    /heal name    /respawn name',
        '/tp name (go to a player)    /bring name (bring a player)',
        '/freeze name    /unfreeze name',
        '/speed number    /jump number    /size number (yourself, or add a name)',
        '/sky 000033    /weather sun|rain|snow',
        'Use "all" as a name for everyone, or "me" for yourself.'
    ]
    const done = (promise) => promise && promise.catch && promise.catch((err) => console.log('Admin command:', err.message || err))

    // "me", "all", an exact name or the start of a name
    const find = (admin, name) => {
        const wanted = String(name || '').trim().toLowerCase()
        if (!wanted) return []
        if (wanted === 'me') return [admin]
        if (wanted === 'all') return [...Game.players]
        const exact = Game.players.filter((p) => p.username.toLowerCase() === wanted)
        if (exact.length) return exact
        const partial = Game.players.filter((p) => p.username.toLowerCase().startsWith(wanted))
        return partial.length === 1 ? partial : []
    }

    const onTargets = (action) => (admin, args) => {
        const targets = find(admin, args)
        if (!targets.length) return void done(admin.message('Player not found.'))
        targets.forEach((target) => action(target, admin))
    }
    const value = (method, min, max) => (admin, args) => {
        const [number, name] = args.trim().split(/\s+/)
        const n = Number(number)
        if (!number || !Number.isFinite(n)) return void done(admin.message('Write a number, for example /speed 10'))
        const targets = find(admin, name || 'me')
        if (!targets.length) return void done(admin.message('Player not found.'))
        targets.forEach((target) => done(method(target, Math.min(max, Math.max(min, n)))))
    }

    const commands = {
        admin: (admin) => HELP.forEach((line) => done(admin.message(line))),
        announce: (admin, args) => {
            const text = args.trim().slice(0, 150)
            if (text) Game.players.forEach((p) => done(p.centerPrint(text, 6)))
        },
        // "all" never includes the admin who typed it
        kick: onTargets((p, admin) => { if (p !== admin) done(p.kick('Kicked by an admin.')) }),
        kill: onTargets((p) => done(p.kill())),
        heal: onTargets((p) => done(p.setHealth(p.maxHealth))),
        respawn: onTargets((p) => done(p.respawn())),
        bring: onTargets((p, admin) => { if (p !== admin) done(p.setPosition(admin.position)) }),
        tp: (admin, args) => {
            const [target] = find(admin, args)
            if (!target || args.trim().toLowerCase() === 'all') return void done(admin.message('Player not found.'))
            done(admin.setPosition(target.position))
        },
        freeze: onTargets((p, admin) => { if (p !== admin) { done(p.setSpeed(0)); done(p.setJumpPower(0)) } }),
        unfreeze: onTargets((p) => { done(p.setSpeed(4)); done(p.setJumpPower(5)) }),
        speed: value((p, n) => p.setSpeed(n), 0, 100),
        jump: value((p, n) => p.setJumpPower(n), 0, 100),
        size: value((p, n) => p.setScale(new Vector3(n, n, n)), 0.1, 20),
        sky: (admin, args) => {
            // The game removes "#" from chat, so it is optional here
            const color = args.trim().replace(/^#/, '')
            if (!/^[0-9a-f]{6}$/i.test(color)) return void done(admin.message('Example: /sky 000033'))
            done(Game.setEnvironment({ skyColor: '#' + color }))
        },
        weather: (admin, args) => {
            const kind = args.trim().toLowerCase()
            if (!['sun', 'rain', 'snow'].includes(kind)) return void done(admin.message('Use sun, rain or snow.'))
            done(Game.setEnvironment({ weather: kind }))
        }
    }

    Game.on('command', (command, p, args) => {
        const name = String(command).toLowerCase()
        if (!Object.hasOwn(commands, name)) return
        if (!p.isAdmin) return void done(p.message('That command is only for admins.'))
        console.log(`[Admin] ${p.username}: /${name} ${args ?? ''}`)
        commands[name](p, String(args ?? ''))
    })
    Game.on('playerJoin', (p) => p.once('initialSpawn', () => {
        if (p.isAdmin) done(p.message('You are an admin. Type /admin to see your commands.'))
    }))
}
