const { withInfoPlist } = require('expo/config-plugins')
const texts = require('./unused-permissions.json')

// Some packages contain code for the microphone, movement and full calendar access. The app never asks
// for those, but Apple can refuse an app whose code could ask and has no text for it. Keep this above
// those packages in app.json: they take the texts out, and the plugin listed first has the last word.
module.exports = (config) =>
  withInfoPlist(config, (mod) => {
    Object.assign(mod.modResults, texts)
    return mod
  })
