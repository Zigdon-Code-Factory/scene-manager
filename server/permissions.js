const ROLES = ['none', 'viewer', 'reviewer', 'artist', 'director', 'owner'];

const CAPABILITY_KEYS = [
  'view',
  'redline',
  'sketch',
  'editShots',
  'branch',
  'approve',
  'publishCut',
  'manageAccess'
];

const ROLE_CAPABILITIES = {
  none: {
    view: false,
    redline: false,
    sketch: false,
    editShots: false,
    branch: false,
    approve: false,
    publishCut: false,
    manageAccess: false
  },
  viewer: {
    view: true,
    redline: false,
    sketch: false,
    editShots: false,
    branch: false,
    approve: false,
    publishCut: false,
    manageAccess: false
  },
  reviewer: {
    view: true,
    redline: true,
    sketch: false,
    editShots: false,
    branch: false,
    approve: false,
    publishCut: false,
    manageAccess: false
  },
  artist: {
    view: true,
    redline: true,
    sketch: true,
    editShots: true,
    branch: true,
    approve: false,
    publishCut: false,
    manageAccess: false
  },
  director: {
    view: true,
    redline: true,
    sketch: true,
    editShots: true,
    branch: true,
    approve: true,
    publishCut: true,
    manageAccess: false
  },
  owner: {
    view: true,
    redline: true,
    sketch: true,
    editShots: true,
    branch: true,
    approve: true,
    publishCut: true,
    manageAccess: true
  }
};

function sanitizeRole(role, allowNone = false) {
  const clean = String(role || '').trim().toLowerCase();
  if (clean === 'none' && allowNone) return 'none';
  if (ROLE_CAPABILITIES[clean] && clean !== 'none') return clean;
  throw new Error(`Invalid permission role: "${role}"`);
}

function sanitizeOverrides(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  CAPABILITY_KEYS.forEach((k) => {
    if (typeof raw[k] === 'boolean') out[k] = raw[k];
  });
  return out;
}

function computeCaps(role, overrides) {
  const base = { ...(ROLE_CAPABILITIES[role] || ROLE_CAPABILITIES.none) };
  if (overrides && typeof overrides === 'object') {
    CAPABILITY_KEYS.forEach((k) => {
      if (typeof overrides[k] === 'boolean') base[k] = overrides[k];
    });
  }
  if (!base.view) {
    CAPABILITY_KEYS.forEach((k) => { base[k] = false; });
  }
  return base;
}

function resolveEffectivePermissions({ user, seriesSetting, seriesGrant, episodeGrant }) {
  if (!user) {
    // Unauthenticated preview: read-only on public/studio series only
    const isRestricted = seriesSetting && seriesSetting.visibility === 'restricted';
    if (isRestricted) {
      return { role: 'none', source: 'guest', caps: computeCaps('none') };
    }
    return { role: 'viewer', source: 'guest', caps: computeCaps('viewer') };
  }

  if (user.isStudioAdmin) {
    return { role: 'owner', source: 'admin', caps: computeCaps('owner') };
  }

  // 1. Episode override takes highest precedence
  if (episodeGrant) {
    const role = episodeGrant.role || 'none';
    return {
      role,
      source: 'episode',
      overrides: episodeGrant.overrides || {},
      caps: computeCaps(role, episodeGrant.overrides)
    };
  }

  // 2. Series-level explicit grant
  if (seriesGrant) {
    const role = seriesGrant.role || 'viewer';
    return {
      role,
      source: 'series',
      overrides: seriesGrant.overrides || {},
      caps: computeCaps(role, seriesGrant.overrides)
    };
  }

  // 3. Series default policy
  const visibility = (seriesSetting && seriesSetting.visibility) || 'studio';
  if (visibility === 'restricted') {
    return { role: 'none', source: 'restricted', caps: computeCaps('none') };
  }
  const defaultRole = (seriesSetting && seriesSetting.defaultRole) || 'viewer';
  return {
    role: defaultRole,
    source: 'default',
    caps: computeCaps(defaultRole)
  };
}

module.exports = {
  ROLES,
  CAPABILITY_KEYS,
  ROLE_CAPABILITIES,
  sanitizeRole,
  sanitizeOverrides,
  computeCaps,
  resolveEffectivePermissions
};
