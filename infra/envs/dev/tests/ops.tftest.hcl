# module ops を root に配線するまで(T-44)、ここで確かめる
mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "ap-northeast-1" }
  }

  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:ap-northeast-1:000000000000:log-group:/ecs-ops/gwlab" }
  }

  mock_resource "aws_cloudwatch_event_rule" {
    defaults = { arn = "arn:aws:events:ap-northeast-1:000000000000:rule/gwlab-ops-provision" }
  }

  mock_resource "aws_ecs_task_definition" {
    defaults = {
      arn                  = "arn:aws:ecs:ap-northeast-1:000000000000:task-definition/gwlab-ops:1"
      arn_without_revision = "arn:aws:ecs:ap-northeast-1:000000000000:task-definition/gwlab-ops"
    }
  }
}

# mock の既定の値は ARN の形でないので、role ごとに指定する
override_resource {
  target = aws_iam_role.execution
  values = { arn = "arn:aws:iam::000000000000:role/gwlab-ops-execution" }
}

override_resource {
  target = aws_iam_role.task
  values = { arn = "arn:aws:iam::000000000000:role/gwlab-ops-task" }
}

override_resource {
  target = aws_iam_role.events
  values = { arn = "arn:aws:iam::000000000000:role/gwlab-ops-events" }
}

variables {
  account_id         = "000000000000"
  name               = "gwlab"
  image              = "gwlab-app:test"
  environment        = { DB_HOST = "db.example" }
  cluster_arn        = "arn:aws:ecs:ap-northeast-1:000000000000:cluster/gwlab"
  task_policy_arn    = "arn:aws:iam::000000000000:policy/gwlab-ops"
  subnet_ids         = ["subnet-1"]
  security_group_ids = ["sg-1"]
  cpu_architecture   = "ARM64"
  cpu                = 256
  memory             = 512
  log_retention_days = 14
}

run "ops_is_started_only_by_the_fixed_event" {
  command = apply

  module {
    source = "../../modules/ops"
  }

  assert {
    condition = jsondecode(aws_cloudwatch_event_rule.this.event_pattern) == {
      source      = ["groupware-lab"]
      detail-type = ["tenant.provisioning_requested"]
    }
    error_message = "rule の pattern が違う"
  }

  assert {
    condition = (
      aws_cloudwatch_event_target.this.input == "{}" &&
      length(aws_cloudwatch_event_target.this.input_transformer) == 0 &&
      coalesce(aws_cloudwatch_event_target.this.input_path, "-") == "-"
    )
    error_message = "event の内容が task に渡る"
  }

  assert {
    condition = (
      jsondecode(aws_ecs_task_definition.this.container_definitions)[0].command == ["node", "apps/server/src/entry/ops.ts", "provision"] &&
      jsondecode(aws_ecs_task_definition.this.container_definitions)[0].readonlyRootFilesystem &&
      jsondecode(aws_ecs_task_definition.this.container_definitions)[0].linuxParameters.capabilities.drop == ["ALL"]
    )
    error_message = "command が固定でないか、コンテナの権限が広い"
  }

  assert {
    condition = (
      length(jsondecode(aws_iam_role.events.assume_role_policy).Statement) == 1 &&
      jsondecode(aws_iam_role.events.assume_role_policy).Statement[0].Principal == { Service = "events.amazonaws.com" } &&
      jsondecode(aws_iam_role.events.assume_role_policy).Statement[0].Condition == { ArnEquals = { "aws:SourceArn" = aws_cloudwatch_event_rule.this.arn } }
    )
    error_message = "rule の role を、ほかから引き受けられる"
  }

  assert {
    condition = (
      length(jsondecode(aws_iam_role_policy.events.policy).Statement) == 2 &&
      jsondecode(aws_iam_role_policy.events.policy).Statement[0].Action == ["ecs:RunTask"] &&
      jsondecode(aws_iam_role_policy.events.policy).Statement[0].Resource == "arn:aws:ecs:ap-northeast-1:000000000000:task-definition/gwlab-ops:*" &&
      jsondecode(aws_iam_role_policy.events.policy).Statement[0].Condition == { ArnEquals = { "ecs:cluster" = var.cluster_arn } } &&
      jsondecode(aws_iam_role_policy.events.policy).Statement[1].Action == ["iam:PassRole"] &&
      toset(jsondecode(aws_iam_role_policy.events.policy).Statement[1].Resource) == toset([aws_iam_role.execution.arn, aws_iam_role.task.arn]) &&
      jsondecode(aws_iam_role_policy.events.policy).Statement[1].Condition == { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
    )
    error_message = "rule の role の権限が広い"
  }

  assert {
    condition = (
      aws_cloudwatch_event_target.this.ecs_target[0].network_configuration[0].subnets == toset(var.subnet_ids) &&
      aws_cloudwatch_event_target.this.ecs_target[0].network_configuration[0].security_groups == toset(var.security_group_ids) &&
      aws_cloudwatch_event_target.this.ecs_target[0].network_configuration[0].assign_public_ip == var.assign_public_ip
    )
    error_message = "task の network が、渡した値と違う"
  }

  assert {
    condition = (
      aws_iam_role_policy_attachment.task.role == aws_iam_role.task.name &&
      aws_iam_role_policy_attachment.task.policy_arn == var.task_policy_arn &&
      aws_ecs_task_definition.this.task_role_arn == aws_iam_role.task.arn
    )
    error_message = "task role の policy が違う"
  }

  assert {
    condition = (
      jsondecode(aws_ecs_task_definition.this.container_definitions)[0].environment == [{ name = "DB_HOST", value = "db.example" }] &&
      !can(jsondecode(aws_ecs_task_definition.this.container_definitions)[0].secrets)
    )
    error_message = "コンテナに、渡した値のほかの環境変数がある"
  }
}
