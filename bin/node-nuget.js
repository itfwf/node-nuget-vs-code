#!/usr/bin/env node
'use strict';
require('../src/cli').main(process.argv.slice(2)).catch(error => {
  console.error('node-nuget — ' + require('../src/core').clean(error.message));
  process.exitCode = 1;
});
