//polyfills for APIs that Vuetify and the workflow graph use but happy-dom lacks
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}

    unobserve() {}

    disconnect() {}
  };
}
if (!globalThis.IntersectionObserver) {
  globalThis.IntersectionObserver = class {
    observe() {}

    unobserve() {}

    disconnect() {}

    takeRecords() {
      return [];
    }
  };
}
if (!window.matchMedia) {
  window.matchMedia = ()=>{
    return {
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {}
    };
  };
}
//Vuetify's menus (v-select) position themselves with visualViewport
if (!window.visualViewport) {
  window.visualViewport = {
    width: window.innerWidth,
    height: window.innerHeight,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.visualViewport = window.visualViewport;
}

//happy-dom has no SVGPoint.matrixTransform. getScreenCTM returns the identity matrix (no layout),
//so tests that use it must work in unzoomed, unpanned coordinates.
{
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const proto = svg.createSVGPoint && Object.getPrototypeOf(svg.createSVGPoint());
  if (proto && !proto.matrixTransform) {
    proto.matrixTransform = function matrixTransform(m) {
      const p = svg.createSVGPoint();
      p.x = m.a * this.x + m.c * this.y + m.e;
      p.y = m.b * this.x + m.d * this.y + m.f;
      return p;
    };
  }
}
