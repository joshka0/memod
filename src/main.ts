#!/usr/bin/env node
/**
 * module: [[memod-cli]]
 * boundary: io
 */
import { main } from "./cli.ts";

process.exitCode = main(process.argv.slice(2));
