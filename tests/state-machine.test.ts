import { describe, expect, it } from "vitest";
import {
  canTransition,
  SHIPMENT_STATUSES,
  TRANSITIONS,
  validateTransition,
} from "../src/domain/state-machine.js";

describe("shipment state machine", () => {
  for (const from of SHIPMENT_STATUSES) {
    for (const to of SHIPMENT_STATUSES) {
      const expectedValid = TRANSITIONS[from].includes(to);

      it(`${expectedValid ? "allows" : "rejects"} ${from} -> ${to}`, () => {
        expect(canTransition(from, to)).toBe(expectedValid);
        const result = validateTransition(from, to);

        if (expectedValid) {
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(result.value).toBe(to);
          }
        } else {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.statusCode).toBe(409);
            expect(result.error.code).toBe("CONFLICT");
          }
        }
      });
    }
  }
});
