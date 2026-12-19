const say = (viText: string, enText: string): void => {
  byId('status').textContent = vi ? viText : enText;
};
say('Đang mở Studio…', 'Opening Studio…');
setTimeout(() => say('Máy hơi bận, vẫn đang mở…', 'Still opening…'), 8000);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') send('quit');
});
