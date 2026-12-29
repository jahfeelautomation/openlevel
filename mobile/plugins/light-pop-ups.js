const { withAndroidStyles } = require('expo/config-plugins')

// The app is always light, but Android's own pop-ups follow the phone. On a phone
// in dark mode they came up black. This gives the app the always-light theme.
module.exports = (config) =>
  withAndroidStyles(config, (mod) => {
    const theme = mod.modResults.resources.style.find((style) => style.$.name === 'AppTheme')
    if (!theme) throw new Error('light-pop-ups: AppTheme is missing from styles.xml')
    theme.$.parent = 'Theme.AppCompat.Light.NoActionBar'
    return mod
  })
