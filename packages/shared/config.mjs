// Operators can upgrade an existing installation without rotating its private configuration.
export function projectSetting(key, env = process.env) {
  const value = env['VOWSHIFT_' + key] || env['CAPACITY_' + key];
  return key === 'SITE_URL' ? currentStudioUrl(value) : value;
}

export const originalStudioOrigin = 'https://capacity-rights-deal-room.cherryhen515.chatgpt.site';
export const publicStudioOrigin = 'https://vowshift.cherryhen515.chatgpt.site';

// Resolve the single renamed Site for transport. Keep signed URLs and ENS records verbatim.
export function currentStudioUrl(value) {
  if (value === originalStudioOrigin || (typeof value === 'string' && value.startsWith(originalStudioOrigin + '/'))) {
    return publicStudioOrigin + value.slice(originalStudioOrigin.length);
  }
  return value;
}
