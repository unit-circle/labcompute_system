# 节点历史指标

在配有 NVIDIA 驱动的 Ubuntu 计算节点运行 DCGM Exporter，使用 `dcgm-counters.csv` 作为采集字段文件。将 exporter 的监听地址限制在本机或采集专网。核对 `/metrics` 含三张卡各自的 UUID 和所需字段。用附带的 `prometheus.yml` 建立抓取任务，默认每 10 秒一次。按实际拓扑调整地址。

将 `grafana-datasource.yml`、`grafana-provider.yml` 放入 Grafana 的对应 provisioning 目录，将 `labcompute-gpus.json` 放入 provider 指定的目录。在服务配置中设置 `LABCOMPUTE_PROMETHEUS_URL`、`LABCOMPUTE_DCGM_INSTANCE`（与 Prometheus 的 instance 标签完全一致）和可选管理员入口 `LABCOMPUTE_GRAFANA_LINK`。Grafana、Prometheus、exporter 不应以匿名方式开放。成员从门户读取已经授权的指标。

本面板按设备 UUID 展示整卡历史。面板按 instance 与 UUID 合并同一块卡，优先使用带单位的指标名，兼容旧格式的百分数和 MiB。新格式的利用率从比例换算为百分数，旧格式的显存从 MiB 换算成字节。部署时核对实际 exporter 暴露的指标及标签。项目实时归属由门户结合调度器、cgroup、宿主机进程和 GPU UUID 采集。多实例/MIG、缺失驱动字段和长期保留策略需按现场部署验证。

参考 [NVIDIA DCGM Exporter](https://docs.nvidia.com/datacenter/dcgm/latest/gpu-telemetry/dcgm-exporter.html) 和 [Grafana provisioning](https://grafana.com/docs/grafana/latest/administration/provisioning/)。

## 机箱电源

装有 ipmitool 且提供本机 IPMI 设备的服务器可以部署只读采集单元。将 labcompute/power.py 以 root:root 0644 安装为 /usr/local/libexec/labcompute-power.py，将本目录的 labcompute-power.service 和 labcompute-power.timer 安装到 /etc/systemd/system/，运行 systemctl daemon-reload 及 systemctl enable --now labcompute-power.timer。门户读取 /run/labcompute-power/sample.json 中的整机瓦数和可用的 PSU 传感器状态。采集器不执行重启或断电。
