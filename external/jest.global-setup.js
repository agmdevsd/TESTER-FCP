'use strict';

/**
 * Pins the host time zone of every Jest worker to UTC so results do not depend
 * on the machine (planner code that uses browser-local Date would otherwise
 * behave differently per developer). Tests that need another browser time
 * zone run the code in a child process (integration/planner/tz-child.js).
 */
module.exports = async () => { process.env.TZ = 'UTC'; };
