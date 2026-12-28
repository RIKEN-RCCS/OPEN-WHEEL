import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import store from "@/store/index.js";

//snackbar in the store (T2). Ported from the Cypress component test of main.
describe("snackbar in the store", ()=>{
  beforeEach(()=>{
    vi.useFakeTimers();
    store.dispatch("clearSnackbarQueue");
  });
  afterEach(()=>{
    vi.useRealTimers();
  });

  //a message shown for a limited time is replaced by an error message (shown until closed);
  //the timer of the first message must not close the error message (an error just after the start
  //of a run disappeared in about 3 seconds)
  it("keeps showing a message which replaced a message shown for a limited time", ()=>{
    store.dispatch("showSnackbar", { message: "run project accepted", timeout: 3000 });
    store.dispatch("showSnackbar", "ssh connection failed");
    vi.advanceTimersByTime(5000);
    expect(store.state.snackbarMessage).toBe("ssh connection failed");
    expect(store.state.openSnackbar).toBe(true);
  });

  it("closes a message shown for a limited time after the time", ()=>{
    store.dispatch("showSnackbar", { message: "run project accepted", timeout: 3000 });
    vi.advanceTimersByTime(1000);
    expect(store.state.openSnackbar).toBe(true);
    vi.advanceTimersByTime(2500);
    expect(store.state.openSnackbar).toBe(false);
  });
});
