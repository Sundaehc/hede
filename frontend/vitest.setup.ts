import "@testing-library/jest-dom/vitest"
import { beforeEach } from "vitest"

// jsdom does not implement scrolling focused options into view.
HTMLElement.prototype.scrollIntoView ??= () => {}

beforeEach(() => window.sessionStorage.clear())
