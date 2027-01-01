import { configure } from "@testing-library/react";

// Continuous integration machines can take more than the default second to parse a file.
configure({ asyncUtilTimeout: 10_000 });

// The sections of the Measure tab start open in the tests, which look inside them.
if (typeof localStorage !== "undefined") localStorage.setItem("averyn.openSections", JSON.stringify({ coordination: true, "hydrogen-bond": true, ring: true, "mean-plane": true, plane: true, void: true, crystal: true }));
