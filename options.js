const DEFAULTS = { enabled: true, autoFetch: true };

function getStorage() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(DEFAULTS, resolve);
  });
}

function save() {
  const values = {
    enabled: document.querySelector('#enabled').checked,
    autoFetch: document.querySelector('#autoFetch').checked
  };
  chrome.storage.sync.set(values, () => {
    const saved = document.querySelector('#saved');
    saved.textContent = '设置已保存';
    window.setTimeout(() => { saved.textContent = ''; }, 1800);
  });
}

getStorage().then((values) => {
  document.querySelector('#enabled').checked = values.enabled;
  document.querySelector('#autoFetch').checked = values.autoFetch;
  document.querySelectorAll('input').forEach((input) => input.addEventListener('change', save));
});
