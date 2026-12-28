const { existsSync } = require('fs')
const { join } = require('path')

// Everything lives in app.json. This only adds the Firebase settings file that
// Android alerts need, when you have one, so the app still builds without it.
module.exports = ({ config }) => {
  const file = './google-services.json'
  if (existsSync(join(__dirname, file))) config.android = { ...config.android, googleServicesFile: file }
  return config
}
