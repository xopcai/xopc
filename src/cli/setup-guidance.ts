/**
 * User-facing setup guidance.
 *
 * First run is `xopc onboard --quick`. Repair of a missing config file or
 * state directory is `xopc doctor --fix`. `init` and `setup` stay available
 * for scripts and other advanced use; their flags and `doctor --fix` behavior
 * are unchanged.
 */
export const FIRST_RUN_COMMAND = 'xopc onboard --quick';
export const REPAIR_COMMAND = 'xopc doctor --fix';

export const FIRST_RUN_HINT = `Run: ${FIRST_RUN_COMMAND}`;
export const REPAIR_HINT = `Run: ${REPAIR_COMMAND}`;
