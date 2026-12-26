# settings.tf の値が、module の resource まで届くことを確かめる
mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "ap-northeast-1" }
  }

  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
}

variables {
  account_id = "000000000000"
  domain     = "gw.example.com"
}

override_data {
  target = data.aws_ssm_parameter.environment
  values = { insecure_value = "dev" }
}

run "data_protection" {
  command = plan

  assert {
    condition = (
      module.database.protection.deletion_protection == false &&
      module.database.protection.skip_final_snapshot == true &&
      module.database.protection.delete_automated_backups == true &&
      module.database.protection.guarded == false &&
      module.database.protection.backup_retention_period == 1
    )
    error_message = "DB の削除の保護か、backup の保持が違う"
  }

  assert {
    condition = (
      module.storage.protection.force_destroy == true &&
      module.storage.protection.guarded == false
    )
    error_message = "bucket の削除の保護が違う"
  }
}

run "size" {
  command = plan

  assert {
    condition = (
      module.database.spec.instance_class == "db.t4g.micro" &&
      module.database.spec.allocated_storage == 20 &&
      module.database.spec.max_allocated_storage == null &&
      module.database.spec.multi_az == false &&
      module.database.spec.engine_version == "18" &&
      module.database.spec.apply_immediately == true &&
      module.database.spec.log_retention_days == 14
    )
    error_message = "DB の設定が違う"
  }
}

run "domain_apex" {
  command = plan

  variables {
    domain = "example.com"
  }

  expect_failures = [var.domain]
}

run "domain_uppercase" {
  command = plan

  variables {
    domain = "GW.example.com"
  }

  expect_failures = [var.domain]
}

run "domain_url" {
  command = plan

  variables {
    domain = "https://gw.example.com"
  }

  expect_failures = [var.domain]
}

run "domain_empty" {
  command = plan

  variables {
    domain = ""
  }

  expect_failures = [var.domain]
}

run "domain_placeholder" {
  command = plan

  variables {
    domain = "<所有する domain の subdomain>"
  }

  expect_failures = [var.domain]
}

run "domain_trailing_dot" {
  command = plan

  variables {
    domain = "gw.example.com."
  }

  expect_failures = [var.domain]
}

run "domain_hyphen" {
  command = plan

  variables {
    domain = "-gw.example.com"
  }

  expect_failures = [var.domain]
}
