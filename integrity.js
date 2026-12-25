// A fingerprint of the server's own code. The website builds the same fingerprint from the
// official files on GitHub and warns players when they differ.
// Not compared: maps, node_modules and the package files.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const CODE = /\.(js|cjs|mjs|json|node)$/i

module.exports = () => {
    const files = fs.readdirSync(__dirname).filter((name) => CODE.test(name) && !/^package(-lock)?\.json$/.test(name))
    // Anything added to user_scripts also runs inside the server
    const extra = path.join(__dirname, 'user_scripts')
    if (fs.existsSync(extra)) {
        for (const name of fs.readdirSync(extra, { recursive: true })) {
            if (CODE.test(name)) files.push('user_scripts/' + name.split(path.sep).join('/'))
        }
    }
    const hash = crypto.createHash('sha256')
    for (const name of files.sort()) {
        // Windows and Unix line endings count as the same file
        const content = fs.readFileSync(path.join(__dirname, name)).toString('latin1').replace(/\r\n/g, '\n')
        hash.update(name + '\0' + content.length + '\0' + content, 'latin1')
    }
    return hash.digest('hex')
}
