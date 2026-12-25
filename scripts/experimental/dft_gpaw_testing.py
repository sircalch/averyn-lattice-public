"""Test-only GPAW workload. Bundled only in debug builds (src-tauri/tauri.testing.conf.json).

It is never selected by a request. The application forwards AVERYN_GPAW_TEST_WORKLOAD only in a debug build, and the
host loads this module only when AVERYN_GPAW_BUILD is "debug". The workload is fixed and inert: a leader and two
descendants that sleep until they are cancelled or the guard's own limits end them. It runs no calculation.
"""

HOLD_ARGV = ("sh", "-c", "sleep 900 & sleep 900 & wait")
