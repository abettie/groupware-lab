mock_provider "aws" {}

variables {
  account_id = "000000000000"
}

# bucket は prevent_destroy なので、後片付けが要らない plan だけで確かめる
run "state_bucket_and_marker" {
  command = plan

  assert {
    condition     = strcontains(output.backend_config, "bucket = \"gwlab-tfstate-prod-000000000000\"\n")
    error_message = "bucket 名が違う"
  }

  assert {
    condition     = strcontains(output.backend_config, "allowed_account_ids = [\"000000000000\"]\n")
    error_message = "allowed_account_ids がない"
  }

  assert {
    condition     = module.state.environment_marker == "prod"
    error_message = "環境の印が違う"
  }
}

run "account_id_empty" {
  command = plan

  variables {
    account_id = ""
  }

  expect_failures = [var.account_id]
}

run "account_id_short" {
  command = plan

  variables {
    account_id = "00000000000"
  }

  expect_failures = [var.account_id]
}

run "account_id_letters" {
  command = plan

  variables {
    account_id = "00000000000a"
  }

  expect_failures = [var.account_id]
}
