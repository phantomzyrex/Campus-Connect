import { io, type Socket } from 'socket.io-client';

let socketInstance: Socket | null = null;
let heartbeatTimer: number | null = null;

export function connectSocket(accessToken: string): Socket {
  if (socketInstance && socketInstance.connected) {
    return socketInstance;
  }

  if (socketInstance) {
    socketInstance.disconnect();
  }

  socketInstance = io({
    path: '/socket.io',
    auth: { token: accessToken },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1500,
  });

  if (heartbeatTimer) window.clearInterval(heartbeatTimer);
  heartbeatTimer = window.setInterval(() => {
    if (socketInstance?.connected) {
      socketInstance.emit('presence:heartbeat');
    }
  }, 30_000);

  return socketInstance;
}

export function getSocket(): Socket | null {
  return socketInstance;
}

export function disconnectSocket(): void {
  if (heartbeatTimer) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}
