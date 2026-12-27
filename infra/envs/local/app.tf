# AWS と同じ image を、API は ECS と ALB、worker は ECS、ops は event から起動する ECS の task で動かす。app_image がなければ作らない(npm run local -- app)
variable "app_image" {
  description = "ECS で動かす image。null なら ECS と ALB を作らない。"
  type        = string
  default     = null
}

variable "alb_http_port" {
  description = "ALB の listener の port。slot ごとに違う。"
  type        = number
  default     = 8080
}

variable "db_ca" {
  description = "DB の CA の証明書(PEM)。コンテナに DB_CA で渡す。公開の証明書で、秘密情報ではない。"
  type        = string
  default     = null
}

variable "app_origin" {
  description = "画面の開発 server の origin。worker のメールの URL と、bucket の CORS に使う。slot ごとに port が違う。"
  type        = string
  default     = "http://127.0.0.1:5173"
}

data "aws_vpc" "default" {
  count   = var.app_image == null ? 0 : 1
  default = true
}

data "aws_subnets" "default" {
  count = var.app_image == null ? 0 : 1

  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default[0].id]
  }
}

data "aws_security_group" "default" {
  count  = var.app_image == null ? 0 : 1
  name   = "default"
  vpc_id = data.aws_vpc.default[0].id
}

module "api" {
  count  = var.app_image == null ? 0 : 1
  source = "../../modules/api"

  name  = "gwlab"
  image = var.app_image
  environment = merge(
    {
      DB_HOST                = module.database.address
      DB_PORT                = tostring(module.database.port)
      FILES_BUCKET           = module.storage.name
      S3_PUBLIC_ENDPOINT_URL = var.endpoint
      APP_ORIGIN             = "http://127.0.0.1:${var.alb_http_port}"
      TRUSTED_PROXY_HOPS     = "1"
    },
    var.db_ca == null ? {} : { DB_CA = var.db_ca },
  )

  task_policy_arn = module.permissions.policy_arns["api"]

  # Floci には VPC の区切りがないので、default のものを使う
  vpc_id                  = data.aws_vpc.default[0].id
  alb_subnet_ids          = data.aws_subnets.default[0].ids
  alb_security_group_ids  = [data.aws_security_group.default[0].id]
  alb_internal            = true
  alb_deletion_protection = false
  listener_port           = var.alb_http_port
  certificate_arn         = null
  target_tls              = true
  allow_http              = true
  task_subnet_ids         = data.aws_subnets.default[0].ids
  task_security_group_ids = [data.aws_security_group.default[0].id]
  assign_public_ip        = false

  cpu_architecture     = "X86_64"
  cpu                  = 256
  memory               = 512
  desired_count        = 1
  deregistration_delay = 5
  log_retention_days   = 7
}

module "worker" {
  count  = var.app_image == null ? 0 : 1
  source = "../../modules/worker"

  name  = "gwlab"
  image = var.app_image
  environment = merge(
    {
      DB_HOST      = module.database.address
      DB_PORT      = tostring(module.database.port)
      AWS_REGION   = "ap-northeast-1"
      MAIL_FROM    = aws_sesv2_email_identity.sender.email_identity
      APP_ORIGIN   = var.app_origin
      FILES_BUCKET = module.storage.name
    },
    var.db_ca == null ? {} : { DB_CA = var.db_ca },
  )

  cluster_arn        = module.api[0].cluster_arn
  task_policy_arn    = module.permissions.policy_arns["worker"]
  subnet_ids         = data.aws_subnets.default[0].ids
  security_group_ids = [data.aws_security_group.default[0].id]

  cpu_architecture   = "X86_64"
  cpu                = 256
  memory             = 512
  desired_count      = 1
  log_retention_days = 7
}

module "ops" {
  count  = var.app_image == null ? 0 : 1
  source = "../../modules/ops"

  name  = "gwlab"
  image = var.app_image
  environment = merge(
    {
      DB_HOST    = module.database.address
      DB_PORT    = tostring(module.database.port)
      AWS_REGION = "ap-northeast-1"
    },
    var.db_ca == null ? {} : { DB_CA = var.db_ca },
  )

  cluster_arn        = module.api[0].cluster_arn
  task_policy_arn    = module.permissions.policy_arns["ops"]
  subnet_ids         = data.aws_subnets.default[0].ids
  security_group_ids = [data.aws_security_group.default[0].id]

  cpu_architecture   = "X86_64"
  cpu                = 256
  memory             = 512
  log_retention_days = 7
}
