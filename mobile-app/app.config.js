// Push notifications: adds the expo-notifications plugin and permission, plus the Firebase file
// when it is available (on EAS from the GOOGLE_SERVICES_JSON file variable, locally from
// ./google-services.json). The Firebase file is kept out of git.
const fs = require('fs');

module.exports = ({ config }) => {
  const file = process.env.GOOGLE_SERVICES_JSON || (fs.existsSync('./google-services.json') ? './google-services.json' : undefined);
  const plugins = (config.plugins ?? []).filter((p) => (Array.isArray(p) ? p[0] : p) !== 'expo-notifications');
  const permissions = [...new Set([...(config.android?.permissions ?? []), 'POST_NOTIFICATIONS'])];
  return {
    ...config,
    plugins: [...plugins, ['expo-notifications', { color: '#E8C66A', defaultChannel: 'default' }]],
    android: { ...config.android, permissions, ...(file ? { googleServicesFile: file } : {}) },
  };
};
