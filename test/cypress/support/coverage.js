/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//collect the coverage of the instrumented client (window.__coverage__) after every test when run with
//--env COVERAGE=true against WHEEL built with WHEEL_COVERAGE=1 (coverage-tools/README.md)
if (Cypress.env("COVERAGE")) {
  let coverages = [];
  //a page that was left during the test keeps its counters in the object
  Cypress.on("window:load", (win)=>{
    if (win.__coverage__ && !coverages.includes(win.__coverage__)) {
      coverages.push(win.__coverage__);
    }
  });
  afterEach(()=>{
    cy.window({ log: false }).then((win)=>{
      if (win.__coverage__ && !coverages.includes(win.__coverage__)) {
        coverages.push(win.__coverage__);
      }
      const data = coverages;
      coverages = [];
      cy.task("coverage:save", data, { log: false });
    });
  });
}
