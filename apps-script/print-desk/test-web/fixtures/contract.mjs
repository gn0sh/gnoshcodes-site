// Frontend's own fixtures, written from architecture §6 until contract/examples.json (task B1) lands.
// Once it does, the stub-integration checks should replay those examples instead. Fake values only.
export const TEST_PIN = "test-pin-000000";
export const KEY = "AbCdEfGhIjKlMnOpQrSt_-"; // 22 chars base64url, fake

export const unlockOk = {
  ok: true,
  data: {
    session: "v1.eyJzaWQiOiJmYWtlIn0.ZmFrZS1zaWc",
    expiresAt: "2026-12-03T18:00:00Z",
    chunkSize: 4194304,
    limits: { modelMaxBytes: 26214400, photoMaxBytes: 2621440, maxPhotos: 3, noteMax: 2000 },
  },
};

export const err = (code, extra = {}) => ({ ok: false, error: Object.assign({ code, message: "msg" }, extra) });

export const ticketPrinting = {
  ticket: 1009,
  title: "Dishwasher rack clip",
  kind: "new print",
  status: "printing",
  statusChangedAt: "2026-12-04T15:00:00Z",
  createdAt: "2026-12-03T15:00:00Z",
  needBy: "2026-12-20",
  quantity: 2,
  colors: ["white"],
  colorNote: "",
  size: "as designed",
  modelLink: "https://www.printables.com/model/1",
  notes: "Line one\nLine two",
  name: "Pat",
  emailMasked: "p***@example.com",
  readyNote: null,
  filamentCost: "$1.40 (45 g PETG)",
  files: [
    { role: "model", name: "clip.stl" },
    { role: "photo", name: "photo 1.jpg" },
  ],
  filesRemoved: false,
  canReply: true,
  messages: [
    { id: "a1", author: "requester", body: "Thanks!", at: "2026-12-03T15:01:00Z" },
    { id: "a2", author: "desk", body: "Printing tonight.", at: "2026-12-04T15:00:00Z" },
  ],
};
