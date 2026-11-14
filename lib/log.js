// Server logging with a volume knob.
//
//   log.info(...)   always printed: start-up, deploys, rare events worth a line
//   log.debug(...)  printed only with LOG_LEVEL=debug: per-request detail
//                   (who is signed in, what a request carried, every row touched)
//   console.warn / console.error stay as they are: problems are always logged.
//
// The default is quiet. Set LOG_LEVEL=debug in /etc/prezenty/prezenty.env (or
// the shell) while chasing a bug, then restart.
const level = String(process.env.LOG_LEVEL || 'info').toLowerCase();
const debugOn = level === 'debug';

module.exports = {
    debug: debugOn ? (...args) => console.log(...args) : () => {},
    info: (...args) => console.log(...args),
    debugEnabled: debugOn
};