// Render only after reviewing the installed absolute launcher on this host.
export function groupsFor(launcher) {
  if (!/^[a-zA-Z0-9_./:\\\-]+$/.test(launcher)) throw new Error('Need a shell-safe absolute path');
  const command = launcher + ' execution hook';
  return Object.fromEntries(['SessionStart','Stop','Interrupt','UserPromptSubmit'].map(event => [
    event, [{hooks:[{type:'command',command,timeout:event === 'Interrupt' ? 3 : 15}]}]
  ]));
}
