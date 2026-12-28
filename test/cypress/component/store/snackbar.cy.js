import store from "@/store/index.js";

describe("snackbar in the store", ()=>{
  beforeEach(()=>{
    cy.clock();
    store.dispatch("clearSnackbarQueue");
  });

  /**
  (an error just after the start of a run disappeared in about 3 seconds)
  a message shown for a limited time is replaced by an error message (shown until closed);
  the timer of the first message must not close the error message
   */
  it("should keep showing a message which replaced a message shown for a limited time", ()=>{
    cy.then(()=>{
      store.dispatch("showSnackbar", { message: "run project accepted", timeout: 3000 });
      store.dispatch("showSnackbar", "ssh connection failed");
    });
    cy.tick(5000);
    cy.then(()=>{
      expect(store.state.snackbarMessage).to.equal("ssh connection failed");
      expect(store.state.openSnackbar).to.be.true;
    });
  });

  it("should close a message shown for a limited time after the time", ()=>{
    cy.then(()=>{
      store.dispatch("showSnackbar", { message: "run project accepted", timeout: 3000 });
    });
    cy.tick(1000);
    cy.then(()=>{
      expect(store.state.openSnackbar).to.be.true;
    });
    cy.tick(2500);
    cy.then(()=>{
      expect(store.state.openSnackbar).to.be.false;
    });
  });
});
