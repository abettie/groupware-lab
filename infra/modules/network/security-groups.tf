locals {
  security_groups = {
    alb    = "Internal ALB"
    api    = "API task"
    worker = "Worker task"
    ops    = "Ops task"
    db     = "Database"
  }

  task_groups = toset(["api", "worker", "ops"])

  # security group どうしの通信。ALB の受信は、CloudFront の VPC origin を作る側で足す
  flows = {
    alb_to_api   = { from = "alb", to = "api", port = 3000 }
    api_to_db    = { from = "api", to = "db", port = 5432 }
    worker_to_db = { from = "worker", to = "db", port = 5432 }
    ops_to_db    = { from = "ops", to = "db", port = 5432 }
  }
}

resource "aws_security_group" "this" {
  for_each = local.security_groups

  name        = "${var.name}-${each.key}"
  description = each.value
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.name}-${each.key}" }
}

resource "aws_vpc_security_group_ingress_rule" "this" {
  for_each = local.flows

  security_group_id            = aws_security_group.this[each.value.to].id
  referenced_security_group_id = aws_security_group.this[each.value.from].id
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}

resource "aws_vpc_security_group_egress_rule" "this" {
  for_each = local.flows

  security_group_id            = aws_security_group.this[each.value.from].id
  referenced_security_group_id = aws_security_group.this[each.value.to].id
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}

resource "aws_vpc_security_group_egress_rule" "https" {
  for_each = local.task_groups

  security_group_id = aws_security_group.this[each.key].id
  # AWS の API と SES に出る。NAT gateway と interface endpoint を置かない設計なので、宛先は絞れない
  cidr_ipv4   = "0.0.0.0/0" #trivy:ignore:AWS-0104
  ip_protocol = "tcp"
  from_port   = 443
  to_port     = 443
}
