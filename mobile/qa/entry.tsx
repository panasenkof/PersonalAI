// Exercise the production app AND its real navigators. Only device services,
// database bridges and OS-supplied window metrics are browser fixtures.
import React from "react";
import { createRoot } from "react-dom/client";
import App from "../App";
import {NebulaScheme} from "../src/design/nebula/scheme";

createRoot(document.getElementById("root")!).render(
  <NebulaScheme.Provider value={new URLSearchParams(location.search).has("light")?"light":"dark"}>
    <App />
  </NebulaScheme.Provider>
);
