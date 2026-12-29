const { withStringsXml } = require('expo/config-plugins')

// Android hands each push to one service only. Ours (modules/alert-buttons) takes them all and passes calls on to
// Twilio, so the service Twilio brings along is switched off. The name is Twilio's own.
module.exports = (config) =>
  withStringsXml(config, (mod) => {
    const resources = mod.modResults.resources
    resources.bool = [
      ...(resources.bool ?? []).filter((item) => item.$.name !== 'twiliovoicereactnative_firebasemessagingservice_enabled'),
      { $: { name: 'twiliovoicereactnative_firebasemessagingservice_enabled' }, _: 'false' },
    ]
    return mod
  })
