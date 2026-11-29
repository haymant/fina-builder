/**
 * Python runtime policy for TAC qlib.
 *
 * pyqlib 0.9.7 publishes wheels through CPython 3.12 only. Keep the
 * application runtime independent from whichever newer system Python happens
 * to be installed on the host, while allowing an explicit operator override.
 */
export const QLIB_PYTHON_VERSION = process.env.TAC_QLIB_PYTHON_VERSION?.trim() || '3.12'
