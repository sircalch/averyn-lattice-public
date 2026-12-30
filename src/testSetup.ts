import { configure } from "@testing-library/react";

// Continuous integration machines can take more than the default second to parse a file.
configure({ asyncUtilTimeout: 10_000 });
