/** Explicit synthetic rehearsal confirmations; never formal approval evidence. */
export const testRegistrationConfirmation = {
  mode: "test",
  version: "overseas-data-v1",
  actions: {
    age: { confirmed: true, version: "overseas-data-v1", sha256: null },
    agreement: { confirmed: true, version: "overseas-data-v1", sha256: null },
    privacy: { confirmed: true, version: "overseas-data-v1", sha256: null },
    overseas: { confirmed: true, version: "overseas-data-v1", sha256: null },
  },
} as const;
