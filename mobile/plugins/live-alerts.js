const { withEntitlementsPlist } = require('expo/config-plugins')

// expo-widgets always switches the app to Apple's test alert service. This puts
// it back on the live one. Keep it first in app.json: the first plugin listed
// has the last word.
module.exports = (config) =>
  withEntitlementsPlist(config, (mod) => {
    mod.modResults['aps-environment'] = 'production'
    return mod
  })
