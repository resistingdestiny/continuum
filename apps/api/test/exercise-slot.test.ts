/**
 * The exercise hold itself (reserveExerciseSlot): taken only via the payment
 * gate after a payment verifies, released on response end or gate finish,
 * never by a late release from an older request.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Response } from "express";

process.env.CONTINUUM_DB = `/tmp/continuum-api-slot-${process.pid}.db`;
process.env.CONTINUUM_API_NO_LISTEN = "1";

import {
  exerciseReservationActive,
  releaseExerciseReservation,
  reserveExerciseSlot,
  resetExerciseReservationsForTests,
} from "../src/exercise-precheck.ts";

function fakeRes(): Response & { locals: Record<string, unknown> } {
  const emitter = new EventEmitter();
  const res = Object.assign(emitter, {
    headersSent: false,
    locals: {} as Record<string, unknown>,
    end(..._args: unknown[]) {
      this.headersSent = true;
      queueMicrotask(() => emitter.emit("finish"));
      return res;
    },
  });
  return res as unknown as Response & { locals: Record<string, unknown> };
}

test("a second reserve is a 409 descriptor; the first response end releases", () => {
  resetExerciseReservationsForTests();
  const resA = fakeRes();
  assert.equal(reserveExerciseSlot("atlas", resA), undefined);
  assert.equal(exerciseReservationActive("atlas"), true);

  const resB = fakeRes();
  const veto = reserveExerciseSlot("atlas", resB);
  assert.equal(veto?.status, 409);
  assert.match(String(veto?.body.error), /already running/);

  resA.end();
  assert.equal(exerciseReservationActive("atlas"), false);
  resetExerciseReservationsForTests();
});

test("a tokened release ignores a wrong token and the backstop lapses", () => {
  resetExerciseReservationsForTests();
  const res = fakeRes();
  reserveExerciseSlot("atlas", res);
  releaseExerciseReservation("atlas", "not-the-token");
  assert.equal(exerciseReservationActive("atlas"), true, "wrong token does not release");
  assert.equal(exerciseReservationActive("atlas", Date.now() + 10 * 60_000), false, "backstop lapses");
  resetExerciseReservationsForTests();
});

test("an answered response reserves nothing", () => {
  resetExerciseReservationsForTests();
  const res = fakeRes();
  res.locals.exerciseDeadlineFired = true;
  assert.equal(reserveExerciseSlot("atlas", res), undefined);
  assert.equal(exerciseReservationActive("atlas"), false);
});

test("the deadline keep flag holds the release until it clears", () => {
  resetExerciseReservationsForTests();
  const res = fakeRes();
  reserveExerciseSlot("atlas", res);
  res.locals.exerciseHoldKeep = true;
  res.end();
  assert.equal(exerciseReservationActive("atlas"), true, "kept: a settlement may still be in flight");
  releaseExerciseReservation("atlas", res.locals.exerciseHold as string);
  assert.equal(exerciseReservationActive("atlas"), false);
});
