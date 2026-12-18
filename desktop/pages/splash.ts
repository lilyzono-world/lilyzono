const say = (viText: string, enText: string): void => {
  byId('status').textContent = vi ? viText : enText;
};
const showConnection = (): void =>
  navigator.onLine
    ? say('Đang mở Studio…', 'Opening Studio…')
    : say(
        'Chưa có mạng. Studio cần internet, ứng dụng sẽ tự thử lại.',
        "You're offline. Studio needs the internet; the app keeps trying.",
      );
showConnection();
addEventListener('online', showConnection);
addEventListener('offline', showConnection);
setTimeout(() => {
  if (navigator.onLine) say('Mạng hơi chậm, vẫn đang tải…', 'Slow connection, still loading…');
}, 8000);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') send('quit');
});
