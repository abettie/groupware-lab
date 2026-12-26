mock_provider "aws" {}

variables {
  account_id = "000000000000"
}

run "matching_marker" {
  command = plan

  override_data {
    target = data.aws_ssm_parameter.environment
    values = { insecure_value = "prod" }
  }

  assert {
    condition     = output.environment == "prod"
    error_message = "environment が違う"
  }
}

run "marker_of_other_environment" {
  command = plan

  override_data {
    target = data.aws_ssm_parameter.environment
    values = { insecure_value = "dev" }
  }

  expect_failures = [data.aws_ssm_parameter.environment]
}

run "account_id_empty" {
  command = plan

  variables {
    account_id = ""
  }

  override_data {
    target = data.aws_ssm_parameter.environment
    values = { insecure_value = "prod" }
  }

  expect_failures = [var.account_id]
}

run "account_id_short" {
  command = plan

  variables {
    account_id = "00000000000"
  }

  override_data {
    target = data.aws_ssm_parameter.environment
    values = { insecure_value = "prod" }
  }

  expect_failures = [var.account_id]
}

run "account_id_letters" {
  command = plan

  variables {
    account_id = "00000000000a"
  }

  override_data {
    target = data.aws_ssm_parameter.environment
    values = { insecure_value = "prod" }
  }

  expect_failures = [var.account_id]
}
