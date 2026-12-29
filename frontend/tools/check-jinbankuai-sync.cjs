// Check the proposed files at their real import paths, without publishing them or executing them.
const fs = require("node:fs")
const path = require("node:path")
const ts = require("typescript")

const project = path.resolve(__dirname, "..")
const overlay = path.resolve(process.argv[2])
const replacements = new Map()
const folders = new Set()
function visit(folder) {
  folders.add(path.resolve(project, folder))
  for (const entry of fs.readdirSync(path.join(overlay, folder), { withFileTypes: true })) {
    const relative = path.join(folder, entry.name)
    if (entry.isDirectory()) visit(relative)
    else replacements.set(path.resolve(project, relative), path.join(overlay, relative))
  }
}
visit("")
const config = ts.getParsedCommandLineOfConfigFile(path.join(project, "tsconfig.json"), { noEmit: true }, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: d => { throw Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")) },
})
const host = ts.createCompilerHost(config.options)
const files = new Set(config.fileNames.map(file => path.resolve(file)))
for (const file of replacements.keys()) {
  if (/\.tsx?$/.test(file)) files.add(file)
}
const source = file => replacements.get(path.resolve(file)) || file
host.readFile = file => ts.sys.readFile(source(file))
host.fileExists = file => ts.sys.fileExists(source(file))
host.directoryExists = dir => folders.has(path.resolve(dir)) || ts.sys.directoryExists(dir)
const program = ts.createProgram([...files], config.options, host)
const errors = [...config.errors, ...ts.getPreEmitDiagnostics(program)]
if (errors.length) {
  console.error(ts.formatDiagnostics(errors.slice(0, 10), host))
  process.exitCode = 1
}
