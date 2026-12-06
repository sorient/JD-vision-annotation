# JD Vision 训练脚本（同步到训练机 ~/AItrain）

由标注服务 A 在「添加训练机 / 同步代码」时通过 SSH/SFTP 下发。支持 Ultralytics **detect / segment / classify**。

## 远端目录约定

```text
~/AItrain/
  train.py
  requirements.txt
  data/{jobId}/     # 任务数据（结束后由 A 清理）
  runs/{jobId}/     # Ultralytics 输出
  jobs/{jobId}/status.json
  jobs/{jobId}/train.log
  jobs/{jobId}/pid
```

## 环境准备

平台开训或点「依赖」时会自动创建 venv 并安装依赖；若检测到 CPU 版 torch 会尝试补装 cu124 轮子。

也可手动：

```bash
python3 -m venv ~/AItrain/.venv
~/AItrain/.venv/bin/pip install -r ~/AItrain/requirements.txt
~/AItrain/.venv/bin/pip install -U torch torchvision --index-url https://download.pytorch.org/whl/cu124
```

`train.py` 强制 GPU + AMP，CPU torch / 无卡会直接失败（不静默退回 CPU）。

探测：`nvidia-smi` 与  
`~/AItrain/.venv/bin/python -c "import torch; print(torch.cuda.is_available(), torch.__version__)"`

## 由 A 启动（勿手动依赖此命令，仅说明）

```bash
cd ~/AItrain
# 检测
python3 train.py --job-id 12 --data-dir data/12 --task detect --model yolo11n.pt --epochs 100 --imgsz 640 --batch 16
# 实例分割
python3 train.py --job-id 13 --data-dir data/13 --task segment --model yolo11n-seg.pt --epochs 100
# 分类（data 根目录含 train/ val/ 类别子目录）
python3 train.py --job-id 14 --data-dir data/14 --task classify --model yolo11n-cls.pt --epochs 50
```
