"""
Email service — clean interface over Zoho SMTP.
Routers must never interact with SMTP directly.
"""
import asyncio
import smtplib
from email.message import EmailMessage
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.mime.base import MIMEBase
from email import encoders
from pathlib import Path
from typing import List, Optional
from app.core.config import settings
from app.core.logging import logger


def send_email(
    recipient: str,
    subject: str,
    html_body: str,
    attachments: Optional[List[str]] = None,
) -> bool:
    """
    Send an email via Zoho SMTP.
    attachments: list of absolute file paths to attach as PDFs.
    Returns True on success, False on failure (non-raising).
    """
    if not settings.SMTP_USER or not settings.SMTP_PASSWORD:
        logger.warning("SMTP credentials not configured — email not sent.")
        return False

    try:
        msg = MIMEMultipart("mixed")
        msg["From"] = settings.SMTP_FROM_EMAIL
        msg["To"] = recipient
        msg["Subject"] = subject

        # HTML body
        msg.attach(MIMEText(html_body, "html"))

        # Attachments
        for path_str in (attachments or []):
            path = Path(path_str)
            if not path.exists():
                logger.warning(f"Attachment not found: {path_str}")
                continue
            part = MIMEBase("application", "octet-stream")
            with open(path, "rb") as f:
                part.set_payload(f.read())
            encoders.encode_base64(part)
            part.add_header(
                "Content-Disposition",
                f"attachment; filename={path.name}",
            )
            msg.attach(part)

        with smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT) as server:
            server.ehlo()
            server.starttls()
            server.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
            server.sendmail(settings.SMTP_FROM_EMAIL, recipient, msg.as_string())

        logger.info(f"Email sent to {recipient}: {subject}")
        return True

    except Exception as e:
        logger.error(f"Email failed to {recipient}: {e}")
        return False


def render_email_graph_svg(
    telemetry_series: list,
    metric: str = "vibration_rms",
    label: str = "Vibration RMS (mm/s)",
    baseline_val: float = 2.0,
    threshold_val: float = 4.0,
) -> str:
    """Generate inline vector HTML SVG telemetry chart for email clients."""
    if not telemetry_series:
        return "<div style='padding:15px; text-align:center; color:#718096;'>No graph data available</div>"

    values = []
    timestamps = []
    for d in telemetry_series[-30:]:
        v = d.get(metric, 0.0) if isinstance(d, dict) else getattr(d, metric, 0.0)
        try:
            values.append(float(v))
        except (ValueError, TypeError):
            values.append(0.0)
        ts = str(d.get("timestamp", "")) if isinstance(d, dict) else str(getattr(d, "timestamp", ""))
        timestamps.append(ts[-8:] if len(ts) >= 8 else ts)

    if not values:
        return ""

    min_val = min(min(values), 0.0)
    max_val = max(max(values) * 1.15, threshold_val * 1.1, 5.0)
    y_range = (max_val - min_val) or 1.0

    width = 560
    height = 150
    pad_left = 45
    pad_bottom = 20
    pad_top = 20
    pad_right = 20

    plot_w = width - pad_left - pad_right
    plot_h = height - pad_top - pad_bottom

    points = []
    n = len(values)
    for i, val in enumerate(values):
        x = pad_left + (i / max(n - 1, 1)) * plot_w
        y = pad_top + plot_h - ((val - min_val) / y_range) * plot_h
        points.append(f"{x:.1f},{y:.1f}")

    poly_str = " ".join(points)

    thresh_y = pad_top + plot_h - ((threshold_val - min_val) / y_range) * plot_h
    base_y = pad_top + plot_h - ((baseline_val - min_val) / y_range) * plot_h

    y_ticks_html = ""
    for tick_v in [min_val, (min_val + max_val) / 2, max_val]:
        tick_y = pad_top + plot_h - ((tick_v - min_val) / y_range) * plot_h
        y_ticks_html += f'<text x="{pad_left - 8}" y="{tick_y + 4}" font-family="monospace" font-size="10" fill="#718096" text-anchor="end">{tick_v:.1f}</text>'
        y_ticks_html += f'<line x1="{pad_left}" y1="{tick_y}" x2="{width - pad_right}" y2="{tick_y}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="2 2" />'

    latest_val = values[-1]
    latest_x = pad_left + plot_w
    latest_y = pad_top + plot_h - ((latest_val - min_val) / y_range) * plot_h

    return f"""
    <div style="background:#ffffff; border:1px solid #e2e8f0; border-radius:8px; padding:14px; margin:16px 0;">
        <div style="font-size:12px; font-weight:700; color:#0f3460; text-transform:uppercase; margin-bottom:8px; display:flex; justify-content:space-between;">
            <span>📈 Live Telemetry Signal Graph — {label}</span>
            <span style="color:#e94560; font-family:monospace;">Latest: {latest_val:.2f}</span>
        </div>
        <svg viewBox="0 0 {width} {height}" style="width:100%; height:auto; overflow:visible;">
            {y_ticks_html}
            <line x1="{pad_left}" y1="{thresh_y}" x2="{width - pad_right}" y2="{thresh_y}" stroke="#e94560" stroke-width="1.5" stroke-dasharray="4 4" />
            <text x="{width - pad_right - 4}" y="{thresh_y - 4}" font-family="sans-serif" font-size="9" fill="#e94560" font-weight="bold" text-anchor="end">CRITICAL THRESHOLD ({threshold_val})</text>
            <line x1="{pad_left}" y1="{base_y}" x2="{width - pad_right}" y2="{base_y}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="3 3" />
            <polygon points="{pad_left},{pad_top + plot_h} {poly_str} {width - pad_right},{pad_top + plot_h}" fill="#0f3460" fill-opacity="0.08" />
            <polyline points="{poly_str}" fill="none" stroke="#0f3460" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="{latest_x}" cy="{latest_y}" r="4" fill="#e94560" stroke="#ffffff" stroke-width="2" />
        </svg>
    </div>
    """


def send_alert_email_rich(
    recipient: str,
    machine_code: str,
    fault_type_label: str,
    fault_bars: list,
    telemetry_series: list,
    pdf_path: str,
    role: str = "ENGINEER",
) -> bool:
    """
    Send an enriched HTML alert email containing:
    1. Primary fault classification highlight
    2. Embedded Inline Telemetry Signal Graph Chart (SVG)
    3. Weekly fault occurrence frequency chart (CSS progress bars)
    4. Live telemetry data table (last N readings)
    5. Attached PDF report
    """
    subject = f"MachSense Alert — {machine_code} — {fault_type_label} ({role} Report)"

    # Render inline vector telemetry graph SVG
    email_graph_html = render_email_graph_svg(
        telemetry_series,
        metric="vibration_rms",
        label="Vibration RMS Trend (mm/s)",
        baseline_val=2.0,
        threshold_val=4.0,
    )

    # Build weekly frequency HTML table with CSS progress bars
    freq_rows = ""
    for bar in fault_bars:
        is_selected = bar.get("label", "").lower() == fault_type_label.lower()
        bg_color = "#e94560" if is_selected else "#0f3460"
        font_weight = "bold" if is_selected else "normal"
        highlight_bg = "background-color:#fee2e2;" if is_selected else ""
        freq_rows += f"""
        <tr style="{highlight_bg}">
            <td style="padding:6px 10px; font-weight:{font_weight};">{bar['label']}</td>
            <td style="padding:6px 10px; text-align:center; font-weight:{font_weight};">{bar['count']}×</td>
            <td style="padding:6px 10px; width:50%;">
                <div style="background:#e2e8f0; border-radius:4px; height:12px; overflow:hidden;">
                    <div style="background:{bg_color}; width:{max(bar['pct'], 5) if bar['count'] > 0 else 0}%; height:100%;"></div>
                </div>
            </td>
        </tr>
        """

    # Build telemetry snapshot HTML table
    telemetry_rows = ""
    for t in telemetry_series[-8:]:  # Show last 8 readings
        telemetry_rows += f"""
        <tr>
            <td style="padding:5px 8px; font-family:monospace; font-size:11px;">{t.get('timestamp', '—')}</td>
            <td style="padding:5px 8px; text-align:right; font-size:12px;">{t.get('rpm', '—')}</td>
            <td style="padding:5px 8px; text-align:right; font-size:12px;">{t.get('temperature', '—')}</td>
            <td style="padding:5px 8px; text-align:right; font-weight:bold; color:#e94560; font-size:12px;">{t.get('vibration_rms', '—')}</td>
            <td style="padding:5px 8px; text-align:right; font-size:12px;">{t.get('kurtosis', '—')}</td>
            <td style="padding:5px 8px; text-align:right; font-size:12px;">{t.get('crest_factor', '—')}</td>
        </tr>
        """

    html_body = f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
        <style>
            body {{ font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #f4f6f9; color: #1a1a2e; margin: 0; padding: 20px; }}
            .container {{ max-width: 620px; background: #ffffff; margin: 0 auto; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden; }}
            .header {{ background: #0f3460; color: #ffffff; padding: 20px 24px; text-align: left; }}
            .header h1 {{ margin: 0; font-size: 20px; font-weight: 700; }}
            .header p {{ margin: 4px 0 0 0; opacity: 0.8; font-size: 13px; }}
            .content {{ padding: 24px; }}
            .badge-box {{ background: #fff5f5; border-left: 4px solid #e94560; padding: 14px 16px; border-radius: 4px; margin-bottom: 20px; }}
            .badge-box h2 {{ margin: 0 0 4px 0; color: #c53030; font-size: 16px; }}
            .badge-box p {{ margin: 0; color: #4a5568; font-size: 13px; }}
            .section-title {{ font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: #0f3460; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px; margin: 20px 0 10px 0; }}
            table {{ width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13px; }}
            th {{ background: #f8f9fc; text-align: left; padding: 8px 10px; color: #4a5568; font-size: 11px; text-transform: uppercase; border-bottom: 1px solid #e2e8f0; }}
            td {{ border-bottom: 1px solid #f0f4f8; }}
            .footer {{ background: #f8f9fc; padding: 16px 24px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #718096; text-align: center; }}
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <h1>MachSense Condition Alert</h1>
                <p>Machine Code: <strong>{machine_code}</strong> | Target: {role} Report</p>
            </div>
            <div class="content">
                <div class="badge-box">
                    <h2>Primary Fault: {fault_type_label}</h2>
                    <p>An alert was generated for machine <strong>{machine_code}</strong>. The classified issue is <strong>{fault_type_label}</strong>.</p>
                </div>

                <div class="section-title">Weekly Fault Frequency (Past 7 Days)</div>
                <p style="font-size: 12px; color: #718096; margin-top:0;">Historical distribution of reported faults for {machine_code}:</p>
                <table>
                    <thead>
                        <tr>
                            <th>Fault Type</th>
                            <th style="text-align:center;">Count</th>
                            <th>Frequency Indicator</th>
                        </tr>
                    </thead>
                    <tbody>
                        {freq_rows}
                    </tbody>
                </table>

                <div class="section-title">Live Telemetry & Vibration Signal Graph</div>
                {email_graph_html}

                <table>
                    <thead>
                        <tr>
                            <th>Time</th>
                            <th style="text-align:right;">RPM</th>
                            <th style="text-align:right;">Temp (°C)</th>
                            <th style="text-align:right;">RMS (mm/s)</th>
                            <th style="text-align:right;">Kurtosis</th>
                            <th style="text-align:right;">Crest</th>
                        </tr>
                    </thead>
                    <tbody>
                        {telemetry_rows or '<tr><td colspan="6" style="padding:10px; text-align:center; color:#718096;">No recent telemetry records available</td></tr>'}
                    </tbody>
                </table>

                <p style="font-size:13px; color:#4a5568; margin-top:20px;">
                    Detailed diagnostic analysis and recommended actions are included in the attached PDF report.
                </p>
            </div>
            <div class="footer">
                MachSense Predictive Maintenance System &bull; Confidential Industrial Report
            </div>
        </div>
    </body>
    </html>
    """

    return send_email(recipient, subject, html_body, [pdf_path] if pdf_path else [])


def send_alert_email_engineer(engineer_email: str, machine_code: str, pdf_path: str) -> bool:
    subject = f"MachSense Alert — {machine_code} — Engineer Report"
    body = f"<p>Please review the attached engineer report for machine <strong>{machine_code}</strong>.</p>"
    return send_email(engineer_email, subject, body, [pdf_path] if pdf_path else [])


def send_alert_email_admin(admin_email: str, machine_code: str, pdf_path: str) -> bool:
    subject = f"MachSense Machine Alert — {machine_code} — Admin Report"
    body = f"<p>Please review the attached admin report for machine <strong>{machine_code}</strong>.</p>"
    return send_email(admin_email, subject, body, [pdf_path] if pdf_path else [])


def send_maintenance_email(engineer_email: str, machine_code: str, scheduled_at: str, maintenance_type: str) -> bool:
    subject = f"MachSense Maintenance Scheduled — {machine_code}"
    body = f"""
    <p>Maintenance has been scheduled for machine <strong>{machine_code}</strong>.</p>
    <ul>
        <li><strong>Type:</strong> {maintenance_type}</li>
        <li><strong>Scheduled:</strong> {scheduled_at}</li>
    </ul>
    <p>Please review the maintenance panel for full details.</p>
    """
    return send_email(engineer_email, subject, body)


def send_shutdown_email(recipients: List[str], machine_code: str) -> None:
    subject = f"MachSense — Manual Shutdown Recorded — {machine_code}"
    body = f"<p>Machine <strong>{machine_code}</strong> has been manually shut down. An audit record has been created.</p>"
    for r in recipients:
        send_email(r, subject, body)
