variable "name" {
  description = "cluster、service、ALB などの名前の先頭に使う"
  type        = string
}

variable "image" {
  type = string
}

variable "environment" {
  description = "コンテナに渡す環境変数。秘密情報は入れない。"
  type        = map(string)
}

variable "task_policy_arn" {
  description = "task role に付ける policy(modules/permissions の api)"
  type        = string
}

variable "vpc_id" {
  type = string
}

variable "alb_subnet_ids" {
  type = list(string)
}

variable "alb_security_group_ids" {
  type = list(string)
}

variable "alb_internal" {
  description = "AWS では true にして、CloudFront の VPC origin からだけ受ける"
  type        = bool
}

variable "alb_deletion_protection" {
  type = bool
}

variable "listener_port" {
  type = number
}

variable "certificate_arn" {
  description = "ALB の証明書。null は HTTP で待ち受ける。"
  type        = string
}

variable "target_tls" {
  description = "ALB からコンテナまでを HTTPS にする。コンテナの API_TLS もこの値で決まる。"
  type        = bool
}

variable "allow_http" {
  description = "暗号化しない区間を許す。証明書のない local だけで true にする。"
  type        = bool
  default     = false
}

variable "task_subnet_ids" {
  type = list(string)
}

variable "task_security_group_ids" {
  description = "受信は ALB の security group からだけにする"
  type        = list(string)
}

variable "assign_public_ip" {
  type = bool
}

variable "cpu_architecture" {
  type = string

  validation {
    condition     = contains(["X86_64", "ARM64"], var.cpu_architecture)
    error_message = "cpu_architecture は X86_64 か ARM64。"
  }
}

variable "cpu" {
  type = number
}

variable "memory" {
  type = number
}

variable "desired_count" {
  type = number
}

variable "deregistration_delay" {
  description = "入れ替えのときに、ALB が処理中の request を待つ秒数"
  type        = number
}

variable "log_retention_days" {
  type = number
}
