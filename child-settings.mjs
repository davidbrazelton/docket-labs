// The settings a session started by another session gets: Shift, whatever model its parent uses, so it
// starts on a low gear of its own brand (its company's start gear, or the start_gear asked for) and shifts up when
// the work needs it. The parent's effort is copied when both are on the same brand: an effort means nothing across brands.
// The parent's permission mode is copied too (#1220), except Plan, which would leave the child unable to do its job, and
// Bypass: both leave the child on the desk's default (deskMode), which is Auto once a hook has blocked Bypass there.
// agentMode: the permission mode the agent above it chose for its runs and their sessions (its mode, #1851), which the
// child gets in their place, so a Bypass agent's sessions stay in Bypass whatever the desk's default.
export function childSettings(parentSettings, parentBrand, childBrand, agentMode = '') {
  const out = { model: 'shift' };
  const mode = parentSettings?.permissionMode;
  if (mode && mode !== 'plan' && mode !== 'bypassPermissions') out.permissionMode = mode;
  else if (agentMode) out.permissionMode = agentMode;
  if (parentSettings?.effort && (parentBrand || 'claude') === (childBrand || 'claude')) out.effort = parentSettings.effort;
  return out;
}
// A session's settings with the mode it means to be in: while Ask me for this step holds it in Ask before acting (askOnce,
// its saved record's), the mode it goes back to after the step (#1718). Its child copies these, so the child does not
// start in that passing mode, and Shift chooses its gears for them, so it is not shifted where that mode can't run.
export function settingsAfterAsk(settings, askOnce) {
  if (!askOnce || settings?.permissionMode !== 'default') return settings;
  return { ...settings, permissionMode: askOnce.back || 'auto' };
}
