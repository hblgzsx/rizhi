const status = document.querySelector('#migration-status');
const button = document.querySelector('#download');

try {
  const saved = localStorage.getItem('rizhi.v1.vault');
  const snapshot = JSON.parse(saved);
  if (snapshot?.version === 1 && typeof snapshot.ciphertext === 'string' && typeof snapshot.salt === 'string' && typeof snapshot.iv === 'string') {
    button.hidden = false;
    button.addEventListener('click', () => {
      const now = new Date().toISOString().replace(/:/g, '-');
      const url = URL.createObjectURL(new Blob([saved], {type: 'application/json'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = `日知_旧空间备份_${now}.vault.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = '备份已开始下载。';
    });
  } else {
    status.textContent = '这个浏览器里没有可导出的日知备份。';
  }
} catch {
  status.textContent = '无法读取这个浏览器中的旧备份。';
}
