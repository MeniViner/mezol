# Release readiness

The corrective build is available for local fixture review. See the [remediation and acceptance record](REMEDIATION_ACCEPTANCE.md). The integration is a draft on the verified application backend base. Its deployment decision depends on the [backend closure gates](../backend-v0.7/closure/README.md).

- Use the separately approved HTTPS preview and test cohort to verify the restricted hosted transport. Public production requires its own same-origin host and live Firebase and source acceptance.
- Approve retailer access, branch and catalog coverage, applicable image rights, receipt verification and prospective shadow evidence independently of the local fixture.
- Run the remaining browser journeys and visual/accessibility checks recorded in the test and coverage reports. Review any mobile-device or assistive-technology cases with actual hardware when those release gates apply.
- The frontend branch does not change the current Firebase deploy configuration. The current live app and isolated test environment have separate release decisions.
