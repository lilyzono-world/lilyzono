import { nativeBackend } from './translation/native-backend.js';

document.querySelector<HTMLButtonElement>('#check-native')?.addEventListener('click', async event => {
  const button = event.currentTarget as HTMLButtonElement;
  const status = document.querySelector<HTMLElement>('#native-status')!;
  button.disabled = true;
  status.textContent = 'Đang kiểm tra kết nối…';
  try {
    const health = await nativeBackend();
    status.textContent = !health ? 'Chưa kết nối. Mở Start-Lilyzono.cmd và cho phép truy cập mạng cục bộ nếu trình duyệt hỏi.'
      : health.runtime.state !== 'ready' ? 'Đã kết nối. Runtime và model sẽ được nạp khi bắt đầu xử lý ảnh.'
      : health.runtime.compute === 'cpu' ? 'Đã kết nối — LibTorch chạy CPU. CUDA của runtime này cần driver NVIDIA hỗ trợ CUDA 13.3.'
      : `Đã kết nối — LibTorch / ${health.runtime.compute?.toUpperCase()}: ${health.runtime.device?.description || ''}.`;
  } finally { button.disabled = false; }
});
