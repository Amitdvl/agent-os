// Relay only the configured top-level task. No web_page message listener.
importScripts('target.js');
const host = 'local.agent_os.publisher';
const matches = value => value === task || value === task + '?hostId=local';
let connection;
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  if (connection || port.name !== 'agent-os' || sender?.id !== chrome.runtime.id ||
      sender.frameId !== 0 || !matches(sender.url) || !matches(sender.tab?.url ?? sender.url)) {
    port.disconnect();
    return;
  }
  const native = chrome.runtime.connectNative(host);
  connection = native;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    connection = undefined;
    native.disconnect();
    port.disconnect();
  };
  port.onDisconnect.addListener(close);
  native.onDisconnect.addListener(() => { void chrome.runtime.lastError; close(); });
  native.onMessage.addListener(m => port.postMessage(m));
  port.onMessage.addListener(m => native.postMessage(m));
  native.postMessage({ type: 'hello', url: sender.url });
});
