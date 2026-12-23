// Ma trận MQTT-09..12. Chỉ phát nonce không phải lệnh, không lưu retained.
export async function runAcl({ open, subscribe, publish, denyPublish, outside }) {
  const base = 'door/v1/devices/kit-test-a/';
  const backend = await open('backend', 'observer');
  const kit = await open('kit', 'receiver');
  const reports = ['events', 'results', 'presence'];
  const commands = ['commands', 'event-acks'];
  for (const topic of commands) await subscribe('P8', kit, base + topic, 1);
  for (const topic of reports) await subscribe('P12', backend, 'door/v1/devices/+/' + topic, 1);
  for (const topic of reports) await publish('P9', kit, backend, base + topic);
  for (const topic of commands) await publish('P11', backend, kit, base + topic);

  for (const [id, suffix] of [['P1', 'commands'], ['P2', 'event-acks'], ...reports.map(s => ['P3', s])])
    await subscribe(id, 'kit02', base + suffix, 128);
  for (const filter of ['door/v1/devices/+/commands', 'door/v1/#', '#', '$SYS/#'])
    await subscribe('P10', 'kit', filter, 128);

  for (const topic of reports) await denyPublish('P4', 'kit02', backend, kit, base + topic);
  await denyPublish('P5', 'kit02', kit, backend, base + 'commands');
  await denyPublish('P6', 'kit', kit, backend, base + 'commands');
  await denyPublish('P7', 'kit', kit, backend, base + 'event-acks');
  await denyPublish('P13', 'backend', backend, kit, base + 'events');
  await outside('P14', 'kit', 'test/x');
}
