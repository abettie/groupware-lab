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
  name       = "gwlab"
  vpc_cidr   = "10.10.0.0/16"
  az_ids     = ["apne1-az1", "apne1-az4"]
}

run "rejects_az3" {
  command = plan

  module {
    source = "../../modules/network"
  }

  variables {
    az_ids = ["apne1-az1", "apne1-az3"]
  }

  expect_failures = [var.az_ids]
}

run "rejects_single_az" {
  command = plan

  module {
    source = "../../modules/network"
  }

  variables {
    az_ids = ["apne1-az1"]
  }

  expect_failures = [var.az_ids]
}

run "network" {
  command = apply

  module {
    source = "../../modules/network"
  }

  assert {
    condition = (
      aws_route.internet.route_table_id == aws_route_table.public.id &&
      aws_route_table.private.id != aws_route_table.public.id &&
      alltrue([for a in aws_route_table_association.private : a.route_table_id == aws_route_table.private.id]) &&
      toset(aws_vpc_endpoint.s3.route_table_ids) == toset([aws_route_table.public.id])
    )
    error_message = "private subnet に外への経路がある"
  }

  assert {
    condition     = alltrue([for s in aws_subnet.public : s.map_public_ip_on_launch == false])
    error_message = "public subnet が public IP address を自動で付ける"
  }

  assert {
    condition = (
      [for s in aws_subnet.public : s.cidr_block] == ["10.10.0.0/24", "10.10.1.0/24"] &&
      [for s in aws_subnet.private : s.cidr_block] == ["10.10.10.0/24", "10.10.11.0/24"]
    )
    error_message = "subnet の CIDR が違う"
  }

  assert {
    condition = alltrue([
      for r in aws_vpc_security_group_ingress_rule.this :
      !contains([for k in ["alb", "worker", "ops"] : aws_security_group.this[k].id], r.security_group_id)
    ])
    error_message = "alb、worker、ops に受信の規則がある"
  }

  assert {
    condition = alltrue([
      for r in aws_vpc_security_group_ingress_rule.this :
      r.cidr_ipv4 == null && r.cidr_ipv6 == null && r.prefix_list_id == null && r.referenced_security_group_id != null
    ])
    error_message = "受信の規則に security group でない指定がある"
  }

  assert {
    condition = alltrue([
      for r in concat(values(aws_vpc_security_group_egress_rule.this), values(aws_vpc_security_group_egress_rule.https)) :
      r.security_group_id != aws_security_group.this["db"].id
    ])
    error_message = "db に送信の規則がある"
  }

  assert {
    condition = (
      alltrue([for r in aws_vpc_security_group_egress_rule.this : r.cidr_ipv4 == null && r.cidr_ipv6 == null]) &&
      alltrue([for r in aws_vpc_security_group_egress_rule.https : r.from_port == 443 && r.to_port == 443 && r.ip_protocol == "tcp"])
    )
    error_message = "443 以外で全宛先への送信がある"
  }

  assert {
    condition = (
      jsondecode(aws_vpc_endpoint.s3.policy).Statement[0].Condition.StringEquals["aws:ResourceAccount"] == "000000000000" &&
      jsondecode(aws_vpc_endpoint.s3.policy).Statement[1].Action == "s3:GetObject" &&
      jsondecode(aws_vpc_endpoint.s3.policy).Statement[1].Resource == "arn:aws:s3:::prod-ap-northeast-1-starport-layer-bucket/*" &&
      length(jsondecode(aws_vpc_endpoint.s3.policy).Statement) == 2
    )
    error_message = "S3 の endpoint の policy が違う"
  }
}
