// Runs the Lua script embedded in a .brk map. Sandbox: no files, no network, no require.
const fs = require('fs')
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require('fengari')

// Scripts are stored as ">LUA <base64>" lines, which the Briksy client and server ignore
function readScript(path) {
    const chunks = fs.readFileSync(path, 'utf8').split(/\r?\n/)
        .filter((l) => l.startsWith('>LUA ')).map((l) => l.slice(5).trim())
    return Buffer.from(chunks.join(''), 'base64').toString('utf8')
}

// The Briksy API, written in Lua. Only numbers, strings and booleans cross into JavaScript.
const PRELUDE = `
local host, create, resume, status = __host, coroutine.create, coroutine.resume, coroutine.status
__host = nil

-- Nothing may swallow the "ran too long" stop, so protected calls pass it on
local rawpcall, pack, unpack, raise = pcall, table.pack, table.unpack, error
local function passOn(results)
  if host("expired") then raise("script ran too long (use wait() inside loops)", 0) end
  return unpack(results, 1, results.n)
end
pcall = function(fn, ...) return passOn(pack(rawpcall(fn, ...))) end
coroutine.resume = function(co, ...) return passOn(pack(resume(co, ...))) end
xpcall = nil
local rep = string.rep
string.rep = function(s, n, sep)
  if (#s + #(sep or "")) * (tonumber(n) or 0) > 1000000 then raise("string.rep result is too big", 2) end
  return rep(s, n, sep)
end
local handlers = { join = {}, leave = {}, chat = {}, touch = {}, click = {}, activated = {}, equipped = {}, unequipped = {}, death = {}, respawn = {}, command = {} }
local sleeping, nextId = {}, 0

local function run(co, ...)
  local ok, value = resume(co, ...)
  if not ok then host("print", "Script error: " .. tostring(value))
  elseif status(co) == "suspended" then
    nextId = nextId + 1
    sleeping[nextId] = co
    host("later", nextId, tonumber(value) or 0)
  end
end

function wait(seconds) coroutine.yield(seconds or 0) end
function spawn(fn) run(create(fn)) end
function delay(seconds, fn) spawn(function() wait(seconds) fn() end) end
function every(seconds, fn)
  spawn(function() while true do wait(math.max(seconds, 0.1)) fn() end end)
end
function print(...)
  local parts = {}
  for i = 1, select("#", ...) do parts[#parts + 1] = tostring((select(i, ...))) end
  host("print", table.concat(parts, "  "))
end
function broadcast(text) host("broadcast", tostring(text)) end

local players = {}
local wrapTeam
local Player = {}
Player.__index = function(self, key)
  if Player[key] then return Player[key] end
  if key == "isAdmin" then return host("playerGet", self.id, "admin") == 1 end
  if key == "team" then return wrapTeam(host("playerGet", self.id, "team")) end
  if key == "name" or key == "score" or key == "health" or key == "x" or key == "y" or key == "z" then
    return host("playerGet", self.id, key)
  end
end
function Player:message(text) host("player", self.id, "message", tostring(text)) end
function Player:center(text, s) host("player", self.id, "center", tostring(text), s or 3) end
function Player:teleport(x, y, z) host("player", self.id, "teleport", x, y, z) end
function Player:kill() host("player", self.id, "kill") end
function Player:respawn() host("player", self.id, "respawn") end
function Player:setHealth(v) host("player", self.id, "health", v) end
function Player:setScore(v) host("player", self.id, "score", v) end
function Player:addScore(v) self:setScore(self.score + (v or 1)) end
function Player:setSpeed(v) host("player", self.id, "speed", v) end
function Player:setJump(v) host("player", self.id, "jump", v) end
function Player:setSize(v) host("player", self.id, "size", v) end
function Player:setColor(hex) host("player", self.id, "color", hex) end
function Player:setPartColor(part, hex) host("player", self.id, "partColor", part, hex) end
function Player:say(text, s)
  host("player", self.id, "speech", tostring(text))
  delay(s or 4, function() host("player", self.id, "speech", "") end)
end
function Player:top(text, s) host("player", self.id, "top", tostring(text), s or 3) end
function Player:bottom(text, s) host("player", self.id, "bottom", tostring(text), s or 3) end
function Player:kick(reason) host("player", self.id, "kick", tostring(reason or "Kicked")) end
function Player:setCameraDistance(v) host("player", self.id, "cameraDistance", v) end
function Player:setFOV(v) host("player", self.id, "fov", v) end
function Player:setTeam(team) host("player", self.id, "team", team.id) end
local function player(id)
  players[id] = players[id] or setmetatable({ id = id }, Player)
  return players[id]
end

local bricks = {}
local Brick = {}
Brick.__index = function(self, key)
  if Brick[key] then return Brick[key] end
  if key == "name" or key == "x" or key == "y" or key == "z" then return host("brickGet", self.id, key) end
end
function Brick:move(x, y, z) host("brick", self.id, "move", x, y, z) end
function Brick:resize(x, y, z) host("brick", self.id, "resize", x, y, z) end
function Brick:setColor(hex) host("brick", self.id, "color", hex) end
function Brick:setVisibility(v) host("brick", self.id, "visibility", v) end
function Brick:setCollision(v) host("brick", self.id, "collision", v and true or false) end
function Brick:destroy() host("brick", self.id, "destroy") end
function Brick:setLight(color, range) host("brick", self.id, "light", color, range or 5) end
function Brick:setRotation(degrees) host("brick", self.id, "rotation", degrees) end
function Brick:unanchor() host("brick", self.id, "unanchor") end
function Brick:anchor() host("brick", self.id, "anchor") end
function Brick:push(x, y, z) host("brick", self.id, "push", x, y, z) end
function Brick:weld(other) host("brick", self.id, "weld", other.id) end
function Brick:unweld() host("brick", self.id, "unweld") end
function Brick:spin(degreesPerSecond) host("brick", self.id, "spin", degreesPerSecond or 90) end
function Brick:piston(x, y, z, seconds) host("brick", self.id, "piston", x, y, z, seconds or 2) end
function Brick:stopMotor() host("brick", self.id, "stopMotor") end
function weldAll(name) host("weldAll", tostring(name)) end
function setGravity(value) host("gravity", value) end
function resetPhysics() host("resetPhysics") end
function explode(x, y, z, radius, power, damage, breakMap)
  host("explode", x, y, z, radius or 10, power or 30, damage or 0, breakMap ~= false)
end
function setClockTime(hours) host("clock", hours) end
function getClockTime() return host("getClock") end
local function listen(kind, self, fn)
  local list = handlers[kind][self.id]
  if not list then
    list = {}
    handlers[kind][self.id] = list
    host(kind, self.id)
  end
  list[#list + 1] = fn
end
function Brick:onTouch(fn) listen("touch", self, fn) end
function Brick:onClick(fn) listen("click", self, fn) end
local function wrap(id)
  bricks[id] = bricks[id] or setmetatable({ id = id }, Brick)
  return bricks[id]
end
function findBricks(name)
  local found = {}
  for id in string.gmatch(host("find", tostring(name)), "%d+") do found[#found + 1] = wrap(tonumber(id)) end
  return found
end
function findBrick(name) return findBricks(name)[1] end
function createBrick(x, y, z, sizeX, sizeY, sizeZ, color, name)
  local id = host("createBrick", x, y, z, sizeX or 1, sizeY or 1, sizeZ or 1, color or "#a3a2a5", name or "")
  if id then return wrap(id) end
end

local tools = {}
local Tool = {}
Tool.__index = function(self, key)
  if Tool[key] then return Tool[key] end
  if key == "name" then return host("toolName", self.id) end
end
function Tool:onActivated(fn) listen("activated", self, fn) end
function Tool:onEquipped(fn) listen("equipped", self, fn) end
function Tool:onUnequipped(fn) listen("unequipped", self, fn) end
function Tool:setEnabled(v) host("toolEnabled", self.id, v and true or false) end
local function tool(id)
  if not id then return nil end
  tools[id] = tools[id] or setmetatable({ id = id }, Tool)
  return tools[id]
end
function createTool(name) return tool(host("createTool", tostring(name))) end
function findTool(name) return tool(host("findTool", tostring(name))) end
function Player:giveTool(t) host("player", self.id, "giveTool", t.id) end
function Player:removeTool(t) host("player", self.id, "removeTool", t.id) end
function Player:equipTool(t) host("player", self.id, "equipTool", t.id) end
function Player:unequipTool(t) host("player", self.id, "unequipTool", t.id) end
function Player:hasTool(t) return host("hasTool", self.id, t.id) == 1 end

local teams = {}
local Team = {}
Team.__index = function(self, key)
  if Team[key] then return Team[key] end
  if key == "name" or key == "color" then return host("teamGet", self.id, key) end
end
function wrapTeam(id)
  if not id then return nil end
  teams[id] = teams[id] or setmetatable({ id = id }, Team)
  return teams[id]
end
function createTeam(name, color) return wrapTeam(host("createTeam", tostring(name), color or "#ffffff")) end
function findTeam(name) return wrapTeam(host("findTeam", tostring(name))) end
function getTeams()
  local found = {}
  for id in string.gmatch(host("teams"), "%d+") do found[#found + 1] = wrapTeam(tonumber(id)) end
  return found
end
function Team:getPlayers()
  local found = {}
  for _, p in ipairs(getPlayers()) do
    if p.team == self then found[#found + 1] = p end
  end
  return found
end
function Team:message(text)
  for _, p in ipairs(self:getPlayers()) do p:message(text) end
end
function Team:setSpawn(x, y, z) host("teamSpawn", self.id, x, y, z) end
function autoTeams() host("autoTeams") end

function setSky(color) host("world", "skyColor", color) end
function setAmbient(color) host("world", "ambient", color) end
function setBaseColor(color) host("world", "baseColor", color) end
function setBaseSize(n) host("world", "baseSize", n) end
function setSunlight(n) host("world", "sunIntensity", n) end
function setWeather(kind) host("world", "weather", kind) end

function center(text, s) host("all", "center", tostring(text), s or 3) end
function top(text, s) host("all", "top", tostring(text), s or 3) end
function bottom(text, s) host("all", "bottom", tostring(text), s or 3) end

-- countdown(10, function(left) end, function() end)
function countdown(seconds, onTick, onDone)
  spawn(function()
    for left = math.floor(seconds), 1, -1 do
      if onTick then onTick(left) end
      wait(1)
    end
    if onDone then onDone() end
  end)
end

function onDeath(fn) table.insert(handlers.death, fn) end
function onRespawn(fn) table.insert(handlers.respawn, fn) end
function onAdminCommand(name, fn)
  onCommand(name, function(player, args)
    if player.isAdmin then fn(player, args) else player:message("That command is only for admins.") end
  end)
end
function onCommand(name, fn)
  name = string.lower((tostring(name):gsub("^/", "")))
  handlers.command[name] = handlers.command[name] or {}
  table.insert(handlers.command[name], fn)
end

function getPlayers()
  local found = {}
  for id in string.gmatch(host("players"), "%d+") do found[#found + 1] = player(tonumber(id)) end
  return found
end
function Player:distanceTo(other)
  local x, y, z = self.x - other.x, self.y - other.y, self.z - other.z
  return math.sqrt(x * x + y * y + z * z)
end
function Player:damage(n) self:setHealth(self.health - n) end

function onJoin(fn) table.insert(handlers.join, fn) end
function onLeave(fn) table.insert(handlers.leave, fn) end
function onChat(fn) table.insert(handlers.chat, fn) end

return function(kind, a, b, c)
  if kind == "resume" then
    local co = sleeping[a]
    sleeping[a] = nil
    if co then run(co) end
    return
  end
  local list, args = handlers[kind], nil
  if kind == "touch" or kind == "click" or kind == "activated" or kind == "equipped" or kind == "unequipped" then
    list, args = list[a] or {}, { player(b) }
  elseif kind == "command" then list, args = list[b] or {}, { player(a), c }
  else args = { player(a), b } end
  for _, fn in ipairs(list) do run(create(fn), table.unpack(args)) end
end
`

// api(name, ...args) is implemented by the game; returns { call(kind, ...) }
function createRuntime(source, api, log = console.log) {
    const L = lauxlib.luaL_newstate()
    for (const [name, open] of [['_G', lualib.luaopen_base], ['table', lualib.luaopen_table],
        ['string', lualib.luaopen_string], ['math', lualib.luaopen_math], ['coroutine', lualib.luaopen_coroutine]]) {
        lauxlib.luaL_requiref(L, to_luastring(name), open, 1)
        lua.lua_pop(L, 1)
    }
    for (const name of ['dofile', 'loadfile', 'load', 'require', 'collectgarbage']) {
        lua.lua_pushnil(L)
        lua.lua_setglobal(L, to_luastring(name))
    }

    // Stops endless loops: every event gets a limited number of instructions
    let steps = 0
    const hook = (state) => {
        if (++steps > 500) {
            lua.lua_sethook(state, hook, lua.LUA_MASKCOUNT, 1)
            lauxlib.luaL_error(state, to_luastring('script ran too long (use wait() inside loops)'))
        }
    }

    lua.lua_pushcfunction(L, (S) => {
        const args = []
        for (let i = 1; i <= lua.lua_gettop(S); i++) {
            const type = lua.lua_type(S, i)
            if (type === lua.LUA_TNUMBER) args.push(lua.lua_tonumber(S, i))
            else if (type === lua.LUA_TBOOLEAN) args.push(lua.lua_toboolean(S, i))
            else if (type === lua.LUA_TSTRING) args.push(new TextDecoder().decode(lua.lua_tostring(S, i)))
            else args.push(null)
        }
        if (args[0] === 'expired') {
            lua.lua_pushboolean(S, steps > 500)
            return 1
        }
        let result
        try { result = api(...args) } catch (err) { log('Script error: ' + err.message) }
        if (typeof result === 'number') lua.lua_pushnumber(S, result)
        else if (typeof result === 'string') lua.lua_pushstring(S, to_luastring(result))
        else lua.lua_pushnil(S)
        return 1
    })
    lua.lua_setglobal(L, to_luastring('__host'))

    const fail = () => {
        const text = lua.lua_tostring(L, -1)
        log('Script error: ' + (text ? to_jsstring(text) : 'unknown'))
        lua.lua_pop(L, 1)
    }
    const load = (code, name) =>
        lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring(name)) === lua.LUA_OK

    if (!load(PRELUDE, '=briksy') || lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) { fail(); return null }
    const dispatch = lauxlib.luaL_ref(L, lua.LUA_REGISTRYINDEX)

    const call = (kind, ...args) => {
        steps = 0
        lua.lua_sethook(L, hook, lua.LUA_MASKCOUNT, 1000)
        lua.lua_rawgeti(L, lua.LUA_REGISTRYINDEX, dispatch)
        lua.lua_pushstring(L, to_luastring(kind))
        for (const arg of args) {
            if (typeof arg === 'number') lua.lua_pushnumber(L, arg)
            else lua.lua_pushstring(L, to_luastring(String(arg ?? '')))
        }
        if (lua.lua_pcall(L, args.length + 1, 0, 0) !== lua.LUA_OK) fail()
    }

    steps = 0
    lua.lua_sethook(L, hook, lua.LUA_MASKCOUNT, 1000)
    if (!load(source, '=map') || lua.lua_pcall(L, 0, 0, 0) !== lua.LUA_OK) fail()
    return { call }
}

// Connects the Lua API to the running node-hill game
function start(source, Game, Vector3, Tool, Brick, sync) {
    const bricks = () => Game.world.bricks
    const ids = new Map() // stable ids, so destroying a brick does not shift the others
    const byId = []
    const idOf = (brick) => {
        if (!ids.has(brick)) { ids.set(brick, byId.length); byId.push(brick) }
        return ids.get(brick)
    }
    const tools = []
    const toolId = (tool) => {
        if (!tools.includes(tool)) tools.push(tool)
        return tools.indexOf(tool)
    }
    const done = (promise) => promise && promise.catch && promise.catch((err) => console.log('Script error:', err.message || err))
    const playerById = (id) => Game.players.find((p) => p.netId === id)
    const num = (v) => { if (!Number.isFinite(v)) throw new Error('a number was expected'); return v }
    const text = (v) => String(v).slice(0, 200)
    let timers = 0
    let created = 0
    let runtime

    const Team = require('node-hill/dist/src/class/Team').default
    const Outfit = require('node-hill/dist/src/class/Outfit').default
    const teams = []
    const teamId = (team) => {
        if (!teams.includes(team)) teams.push(team)
        return teams.indexOf(team)
    }
    const spawns = new Map() // team -> position
    let balance = false
    const hex = (v) => {
        if (!/^#[0-9a-fA-F]{6}$/.test(v)) throw new Error('color must look like "#ff0000"')
        return v
    }
    const between = (v, min, max) => Math.min(max, Math.max(min, num(v)))
    const goToSpawn = (p) => {
        const spot = spawns.get(p.team)
        if (spot) done(p.setPosition(spot))
    }
    const joinTeam = (p, team) => {
        done(p.setTeam(team))
        goToSpawn(p)
    }
    const smallestTeam = () => {
        const size = (t) => Game.players.filter((p) => p.team === t).length
        return [...Game.world.teams].sort((x, y) => size(x) - size(y))[0]
    }
    const PARTS = ['head', 'torso', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg']
    const paint = (p, parts, color) => {
        const outfit = new Outfit()
        for (const part of parts) outfit[part](color)
        done(p.setOutfit(outfit))
    }

    const api = (name, a, b, c, d, e, f, g, h) => {
        if (name === 'print') return console.log('[Lua]', String(a).slice(0, 500))
        if (name === 'broadcast') return void Game.messageAll(text(a))
        if (name === 'later') {
            if (timers >= 500) throw new Error('too many timers')
            timers++
            return void setTimeout(() => { timers--; runtime.call('resume', a) }, Math.max(50, Math.min(b, 3600) * 1000))
        }
        if (name === 'clock') return void sync.setClock(num(a))
        if (name === 'getClock') return sync.clock
        if (name === 'gravity') return void sync.gravity(between(a, 0, 500))
        if (name === 'resetPhysics') return void sync.reset()
        if (name === 'weldAll') return void sync.weld(bricks().filter((x) => x.name === a))
        if (name === 'explode') {
            const x = num(a), y = num(b), z = num(c), radius = between(d, 0.5, 100), power = between(e, 0, 200), damage = between(f, 0, 1000000)
            sync.explode(x, y, z, radius, power, g !== false)
            if (damage > 0) {
                for (const p of Game.players) {
                    if (p.alive && Math.hypot(p.position.x - x, p.position.y - y, p.position.z + 2.5 - z) <= radius) done(p.setHealth(p.health - damage))
                }
            }
            return
        }
        if (name === 'createTeam') {
            const existing = Game.world.teams.find((t) => t.name === a)
            if (existing) return teamId(existing)
            if (Game.world.teams.length >= 16) throw new Error('too many teams')
            const team = new Team(text(a).slice(0, 30), hex(b))
            done(Game.newTeam(team))
            return teamId(team)
        }
        if (name === 'findTeam') {
            const found = Game.world.teams.find((t) => t.name === a)
            return found ? teamId(found) : undefined
        }
        if (name === 'teams') return Game.world.teams.map(teamId).join(',')
        if (name === 'teamGet') return teams[a][b]
        if (name === 'teamSpawn') return void spawns.set(teams[a], new Vector3(num(b), num(c), num(d)))
        if (name === 'autoTeams') {
            balance = true
            for (const p of Game.players) if (!p.team && Game.world.teams.length) joinTeam(p, smallestTeam())
            return
        }
        if (name === 'world') {
            let value = b
            if (a === 'weather') {
                if (!['sun', 'rain', 'snow'].includes(b)) throw new Error('weather must be "sun", "rain" or "snow"')
            } else if (a === 'baseSize') value = Math.round(between(b, 0, 2000))
            else if (a === 'sunIntensity') value = Math.round(between(b, 0, 5000))
            else value = hex(b)
            return void done(Game.setEnvironment({ [a]: value }))
        }
        if (name === 'all') {
            const send = { center: 'centerPrint', top: 'topPrint', bottom: 'bottomPrint' }[a]
            for (const p of Game.players) done(p[send](text(b), num(c)))
            return
        }
        if (name === 'createBrick') {
            const position = new Vector3(num(a), num(b), num(c)), size = new Vector3(num(d), num(e), num(f))
            if (Math.min(size.x, size.y, size.z) <= 0) throw new Error('brick size must be above 0')
            if (!/^#[0-9a-fA-F]{6}$/.test(g)) throw new Error('brick color must look like "#ff0000"')
            if (++created > 3000) throw new Error('too many bricks created')
            const brick = new Brick(position, size, g)
            brick.name = text(h)
            done(Game.newBrick(brick))
            return idOf(brick)
        }
        if (name === 'createTool') {
            if (tools.length >= 100) throw new Error('too many tools')
            return toolId(new Tool(text(a).slice(0, 30)))
        }
        if (name === 'findTool') {
            const found = [...tools, ...Game.world.tools].find((t) => t.name === a)
            return found ? toolId(found) : undefined
        }
        if (name === 'toolName') return tools[a].name
        if (name === 'toolEnabled') return void (tools[a].enabled = b)
        if (name === 'activated' || name === 'equipped' || name === 'unequipped') {
            return void tools[a].on(name, (p) => runtime.call(name, a, p.netId))
        }
        if (name === 'players') return Game.players.map((p) => p.netId).join(',')
        if (name === 'hasTool') return playerById(a)?.inventory.includes(tools[b]) ? 1 : 0
        if (name === 'find') return bricks().filter((x) => x.name === a).map(idOf).join(',')
        if (name === 'touch') return void byId[a].touching((p) => runtime.call('touch', a, p.netId))
        if (name === 'click') return void byId[a].clicked((p, near) => near && runtime.call('click', a, p.netId))
        if (name === 'brickGet') return b === 'name' ? byId[a].name : byId[a].position[b]
        if (name === 'brick') {
            const brick = byId[a]
            if (brick.destroyed) return
            if (b === 'unanchor') sync.unanchor(brick)
            else if (b === 'anchor') sync.anchor(brick)
            else if (b === 'push') sync.push(brick, between(c, -200, 200), between(d, -200, 200), between(e, -200, 200))
            else if (b === 'weld') { if (byId[c] && !byId[c].destroyed) sync.weld([brick, byId[c]]) }
            else if (b === 'unweld') sync.unweld(brick)
            else if (b === 'spin') sync.spin(brick, between(c, -1440, 1440))
            else if (b === 'piston') sync.piston(brick, between(c, -500, 500), between(d, -500, 500), between(e, -500, 500), between(f, 0.1, 600))
            else if (b === 'stopMotor') sync.stopMotor(brick)
            else if (b === 'move') { sync.forget(brick); brick.setPosition(new Vector3(num(c), num(d), num(e))) }
            else if (b === 'resize') brick.setScale(new Vector3(num(c), num(d), num(e)))
            else if (b === 'color' && /^#[0-9a-fA-F]{6}$/.test(c)) brick.setColor(c)
            else if (b === 'visibility') brick.setVisibility(num(c))
            else if (b === 'collision') brick.setCollision(c)
            else if (b === 'destroy') { sync.forget(brick); brick.destroy() }
            else if (b === 'light') {
                hex(c)
                brick.lightEnabled = true
                done(brick.setLightColor(c))
                done(brick.setLightRange(Math.round(between(d, 1, 50))))
            }
            else if (b === 'rotation') done(brick.setRotation(((Math.round(num(c) / 90) * 90) % 360 + 360) % 360))
            return
        }
        const p = playerById(a)
        if (!p) return name === 'playerGet' ? (b === 'name' ? '' : 0) : undefined
        if (name === 'playerGet') {
            if (b === 'name') return p.username
            if (b === 'score' || b === 'health') return p[b]
            if (b === 'admin') return p.isAdmin ? 1 : 0
            if (b === 'team') return p.team ? teamId(p.team) : undefined
            return p.position[b]
        }
        if (b.endsWith('Tool')) {
            const tool = tools[c]
            if (!tool) return
            if (b === 'giveTool' && !p.inventory.includes(tool)) done(p.addTool(tool))
            else if (b === 'removeTool') done(p.removeTool(tool))
            else if (b === 'equipTool' && p.toolEquipped !== tool) done(p.equipTool(tool))
            else if (b === 'unequipTool') done(p.unequipTool(tool))
            return
        }
        if (b === 'message') done(p.message(text(c)))
        else if (b === 'center') done(p.centerPrint(text(c), num(d)))
        else if (b === 'teleport') done(p.setPosition(new Vector3(num(c), num(d), num(e))))
        else if (b === 'kill') done(p.kill())
        else if (b === 'respawn') done(p.respawn())
        else if (b === 'health') done(p.setHealth(num(c)))
        else if (b === 'score') done(p.setScore(num(c)))
        else if (b === 'speed') done(p.setSpeed(num(c)))
        else if (b === 'jump') done(p.setJumpPower(num(c)))
        else if (b === 'size') { const n = between(c, 0.1, 20); done(p.setScale(new Vector3(n, n, n))) }
        else if (b === 'color') paint(p, PARTS, hex(c))
        else if (b === 'partColor') {
            if (!PARTS.includes(c)) throw new Error('part must be one of: ' + PARTS.join(', '))
            paint(p, [c], hex(d))
        }
        else if (b === 'speech') done(p.setSpeech(text(c).slice(0, 80)))
        else if (b === 'top') done(p.topPrint(text(c), num(d)))
        else if (b === 'bottom') done(p.bottomPrint(text(c), num(d)))
        else if (b === 'kick') done(p.kick(text(c)))
        else if (b === 'cameraDistance') done(p.setCameraDistance(Math.round(between(c, 0, 500))))
        else if (b === 'fov') done(p.setCameraFOV(Math.round(between(c, 10, 120))))
        else if (b === 'team') { if (teams[c]) joinTeam(p, teams[c]) }
    }

    runtime = createRuntime(source, api)
    if (!runtime) return
    Game.on('playerJoin', (p) => p.once('initialSpawn', () => {
        if (balance && !p.team && Game.world.teams.length) joinTeam(p, smallestTeam())
        p.on('died', () => runtime.call('death', p.netId))
        p.on('respawn', () => {
            goToSpawn(p)
            runtime.call('respawn', p.netId)
        })
        runtime.call('join', p.netId)
    }))
    Game.on('command', (command, p, args) => runtime.call('command', p.netId, String(command).toLowerCase(), String(args ?? '')))
    Game.on('playerLeave', (p) => runtime.call('leave', p.netId))
    Game.on('chatted', (p, message) => runtime.call('chat', p.netId, message))
    console.log('Lua script loaded.')
}

module.exports = { readScript, createRuntime, start }
