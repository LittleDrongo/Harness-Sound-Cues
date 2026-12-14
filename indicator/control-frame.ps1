param(
    [int]$ParentPid = 0,
    [string]$StateFile = "$env:TEMP\harness-tweaks-control-frame.state",
    [string]$StyleFile = "$env:TEMP\harness-tweaks-control-frame.style",
    [int]$Thickness = 4,
    [string]$Color = '#FF3B30'
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @'
using System;
using System.Runtime.InteropServices;

public static class HarnessFrameNative
{
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TRANSPARENT = 0x00000020;
    public const int WS_EX_LAYERED = 0x00080000;
    public const int WS_EX_NOACTIVATE = 0x08000000;

    [DllImport("user32.dll")]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll")]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(
        IntPtr hWnd,
        IntPtr hWndInsertAfter,
        int X,
        int Y,
        int cx,
        int cy,
        uint uFlags);
}
'@

$virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
$script:borderThickness = [Math]::Min(16, [Math]::Max(1, $Thickness))
$script:borderHex = $Color
$script:borderColor = [System.Drawing.ColorTranslator]::FromHtml($Color)

$form = New-Object System.Windows.Forms.Form
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$form.Location = New-Object System.Drawing.Point($virtual.X, $virtual.Y)
$form.Size = New-Object System.Drawing.Size($virtual.Width, $virtual.Height)
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.MinimizeBox = $false
$form.MaximizeBox = $false
$form.ControlBox = $false
$form.BackColor = [System.Drawing.Color]::Magenta
$form.TransparencyKey = [System.Drawing.Color]::Magenta

$form.Add_HandleCreated({
    $extended = [HarnessFrameNative]::GetWindowLong($form.Handle, [HarnessFrameNative]::GWL_EXSTYLE)
    $extended = $extended -bor [HarnessFrameNative]::WS_EX_TRANSPARENT -bor [HarnessFrameNative]::WS_EX_LAYERED -bor [HarnessFrameNative]::WS_EX_NOACTIVATE
    [HarnessFrameNative]::SetWindowLong($form.Handle, [HarnessFrameNative]::GWL_EXSTYLE, $extended) | Out-Null
})

function Set-OverlayStyles {
    $extended = [HarnessFrameNative]::GetWindowLong($form.Handle, [HarnessFrameNative]::GWL_EXSTYLE)
    $extended = $extended -bor [HarnessFrameNative]::WS_EX_TRANSPARENT -bor [HarnessFrameNative]::WS_EX_LAYERED -bor [HarnessFrameNative]::WS_EX_NOACTIVATE
    [HarnessFrameNative]::SetWindowLong($form.Handle, [HarnessFrameNative]::GWL_EXSTYLE, $extended) | Out-Null
}

$form.Add_Paint({
    param($sender, $eventArgs)

    $graphics = $eventArgs.Graphics
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

    $pen = New-Object System.Drawing.Pen($script:borderColor, $script:borderThickness)
    try {
        foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
            $bounds = $screen.Bounds
            $inset = [int]($script:borderThickness / 2)
            $rectangle = New-Object System.Drawing.Rectangle(
                (($bounds.X - $virtual.X) + $inset),
                (($bounds.Y - $virtual.Y) + $inset),
                ($bounds.Width - $script:borderThickness),
                ($bounds.Height - $script:borderThickness))
            $graphics.DrawRectangle($pen, $rectangle)
        }
    }
    finally {
        $pen.Dispose()
    }
})

$stateTimer = New-Object System.Windows.Forms.Timer
$stateTimer.Interval = 100
$script:tick = 0

$stateTimer.Add_Tick({
    $script:tick++
    if ($ParentPid -gt 0 -and ($script:tick % 10) -eq 0) {
        if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
            $form.Close()
            return
        }
    }

    $value = ''
    try {
        if (Test-Path -LiteralPath $StateFile) {
            $value = [System.IO.File]::ReadAllText($StateFile).Trim()
        }
    }
    catch {
        $value = ''
    }

    $newThickness = $script:borderThickness
    $newHex = $script:borderHex
    try {
        if (Test-Path -LiteralPath $StyleFile) {
            foreach ($line in [System.IO.File]::ReadAllLines($StyleFile)) {
                if ($line -match '^\s*thickness\s*=\s*(\d+)\s*$') {
                    $candidate = [int]$Matches[1]
                    if ($candidate -ge 1 -and $candidate -le 16) {
                        $newThickness = $candidate
                    }
                }
                elseif ($line -match '^\s*color\s*=\s*(#[0-9a-fA-F]{6})\s*$') {
                    $newHex = $Matches[1]
                }
            }
        }
    }
    catch {
    }
    if ($newThickness -ne $script:borderThickness -or $newHex -ne $script:borderHex) {
        $script:borderThickness = $newThickness
        $script:borderHex = $newHex
        $script:borderColor = [System.Drawing.ColorTranslator]::FromHtml($newHex)
        if ($form.Visible) {
            $form.Invalidate()
        }
    }

    if ($value -eq 'show') {
        $value = 'control'
    }

    if ($value -eq 'warning' -or $value -eq 'control') {
        $targetOpacity = if ($value -eq 'warning') { 1.0 } else { 0.45 }
        if (-not $form.Visible) {
            $form.Opacity = $targetOpacity
            $form.Show()
            Set-OverlayStyles
            $form.Opacity = $targetOpacity
            [HarnessFrameNative]::SetWindowPos(
                $form.Handle,
                [IntPtr](-1),
                0,
                0,
                0,
                0,
                0x0001 -bor 0x0002 -bor 0x0010) | Out-Null
        }
        elseif ([Math]::Abs($form.Opacity - $targetOpacity) -gt 0.01) {
            $form.Opacity = $targetOpacity
        }
    }
    elseif ($form.Visible) {
        $form.Hide()
    }
})

$form.Add_FormClosed({
    $stateTimer.Stop()
    $stateTimer.Dispose()
})

$stateTimer.Start()
$form.Show()
Set-OverlayStyles
$form.Hide()
[System.Windows.Forms.Application]::Run($form)
