#!/usr/bin/env node
import { snapshot } from "./plugins/neon-requests/usage.mjs"
console.log(await snapshot())
