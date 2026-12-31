import { createSocket } from 'node:dgram';
import { once } from 'node:events';

/** A real, tiny DNS server for TXT records, so tests use the same resolver as production. */
export async function startDns() {
  const records = new Map<string, string[]>();
  const state = { failing: false };
  const socket = createSocket('udp4');
  socket.on('message', (query, from) => {
    let end = 12;
    const labels: string[] = [];
    while (query[end]) {
      const length = query[end]!;
      labels.push(query.toString('latin1', end + 1, end + 1 + length));
      end += length + 1;
    }
    end += 5;
    const found = records.get(labels.join('.').toLowerCase());
    const answers = (state.failing ? [] : (found ?? [])).map((text) => {
      // Long values are split into parts of at most 255 bytes, as in real DNS.
      const parts = text.match(/.{1,20}/gs)!.map((p) => Buffer.from([p.length, ...Buffer.from(p)]));
      const data = Buffer.concat(parts);
      const head = Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 0, 0, 0]);
      head.writeUInt16BE(data.length, 10);
      return Buffer.concat([head, data]);
    });
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header[2] = 0x81;
    header[3] = 0x80 | (state.failing ? 2 : found ? 0 : 3);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(answers.length, 6);
    socket.send(
      Buffer.concat([header, query.subarray(12, end), ...answers]),
      from.port,
      from.address,
    );
  });
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  return {
    records,
    state,
    address: `127.0.0.1:${socket.address().port}`,
    stop: () => socket.close(),
  };
}
