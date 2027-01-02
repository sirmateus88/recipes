const {plainText} = require('./siteData')

// "For the frosting:", "Frosting" and "To make the frosting" are one section
const sectionKey = name => plainText(name)
  .toLowerCase()
  .replace(/\s*:$/, '')
  .replace(/^(?:for the|to make the|make the)\s+/, '')
  .trim()

const sectionName = text => plainText(text).replace(/\s*:$/, '')

module.exports = {sectionKey, sectionName}
