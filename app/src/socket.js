// Socket.IO client singleton + a small promise wrapper around ack callbacks.

import { io } from 'socket.io-client';
import { SERVER_URL } from './config';

export const socket = io(SERVER_URL, {
  autoConnect: true,
  transports: ['websocket', 'polling'],
});

/**
 * Emit an event and resolve with the server's ack payload.
 * Rejects if the server doesn't ack within `timeout` ms.
 */
export function emitAsync(event, payload, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for "${event}"`)),
      timeout
    );
    socket.emit(event, payload, (response) => {
      clearTimeout(timer);
      if (response?.error) reject(new Error(response.error));
      else resolve(response);
    });
  });
}
