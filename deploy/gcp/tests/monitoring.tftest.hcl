# Verify the public readiness probe and its location threshold without accessing production.
mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "1003645384869" }
  }
}
mock_provider "google-beta" {}
mock_provider "random" {}

run "public_readiness" {
  command = plan
  variables {
    alert_email = "operator@example.invalid"
  }
  assert {
    condition = (
      google_monitoring_uptime_check_config.readiness.period == "60s" &&
      google_monitoring_uptime_check_config.readiness.log_check_failures &&
      google_monitoring_uptime_check_config.readiness.monitored_resource[0].labels.host == "littlesay.app" &&
      google_monitoring_uptime_check_config.readiness.http_check[0].path == "/api/ready" &&
      google_monitoring_uptime_check_config.readiness.http_check[0].use_ssl &&
      google_monitoring_uptime_check_config.readiness.http_check[0].validate_ssl
    )
    error_message = "Check database readiness over verified HTTPS every minute and log failures."
  }
  assert {
    condition = one([
      for rule in google_monitoring_alert_policy.readiness.conditions[0].condition_threshold :
      rule.duration == "180s" && rule.trigger[0].count == 2 &&
      rule.comparison == "COMPARISON_GT" && rule.threshold_value == 0 &&
      rule.aggregations[0].alignment_period == "60s" && rule.aggregations[0].per_series_aligner == "ALIGN_NEXT_OLDER" &&
      rule.aggregations[0].cross_series_reducer == "REDUCE_COUNT_FALSE" &&
      one(rule.aggregations[0].group_by_fields) == "metric.label.checker_location"
    ])
    error_message = "Readiness must fail in at least two distinct locations for three minutes before alerting."
  }
}
