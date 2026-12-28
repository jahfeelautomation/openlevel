const { withAndroidStyles } = require('expo/config-plugins')

// The app is always dark, but Android's own pop-ups follow the phone. On a phone
// in light mode they came up white. This gives the app the always-dark theme.
module.exports = (config) =>
  withAndroidStyles(config, (mod) => {
    const theme = mod.modResults.resources.style.find((style) => style.$.name === 'AppTheme')
    if (!theme) throw new Error('dark-pop-ups: AppTheme is missing from styles.xml')
    theme.$.parent = 'Theme.AppCompat.NoActionBar'
    return mod
  })
