// 浏览器未提供 HTTP 响应时，无法区分服务器不可达和网络中断。
export function errorMessage(message: string): string {
  const normalized = message.trim().toLowerCase()
  if (['load failed', 'loadfailed', 'failed to fetch', 'networkerror when attempting to fetch resource.'].includes(normalized)) {
    return typeof navigator !== 'undefined' && navigator.onLine === false
      ? '当前设备已离线，请联网后重试。'
      : '未能连接到服务器，请检查网络或稍后重试。'
  }
  return message
}
