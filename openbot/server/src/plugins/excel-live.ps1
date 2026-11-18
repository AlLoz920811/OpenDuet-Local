$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$excel = $null
$book = $null
$sheet = $null
$range = $null
function Range-State($target) {
    $rows = @(); $formulas = @()
    for ($r = 1; $r -le $target.Rows.Count; $r++) {
        $values = @(); $rowFormulas = @()
        for ($c = 1; $c -le $target.Columns.Count; $c++) {
            $cell = $target.Cells.Item($r,$c)
            try { $values += $cell.Value2; $rowFormulas += $cell.Formula } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($cell) }
        }
        $rows += ,$values; $formulas += ,$rowFormulas
    }
    $payload = [ordered]@{values=$rows;formulas=$formulas} | ConvertTo-Json -Depth 10 -Compress
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($payload)))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
    return @{values=$rows;formulas=$formulas;hash=$hash}
}
function Color-Number([string]$hex) {
    return [Convert]::ToInt32($hex.Substring(1,2),16) + 256*[Convert]::ToInt32($hex.Substring(3,2),16) + 65536*[Convert]::ToInt32($hex.Substring(5,2),16)
}
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $a = $request.args
    $excel = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
    if ($request.operation -eq 'list_open_workbooks') {
        $books = @()
        foreach ($item in $excel.Workbooks) {
            try { $sheets = @(); foreach ($s in $item.Worksheets) { try {$sheets += $s.Name} finally {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($s)} }; $books += @{workbook=$item.FullName;name=$item.Name;sheets=$sheets;readOnly=$item.ReadOnly;saved=$item.Saved} } finally {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($item)}
        }
        $result = @{workbooks=$books}
    } else {
        foreach ($item in $excel.Workbooks) {
            if ($item.FullName -ceq $a.workbook) {$book=$item; break}
            [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item)
        }
        if ($null -eq $book) {throw 'El libro ya no esta abierto o la ruta no coincide. Lista los libros otra vez.'}
        if ($request.operation -notin @('read_range') -and $book.ReadOnly) {throw 'El libro es de solo lectura.'}
        if ($request.operation -eq 'save_workbook') {
            if (-not $book.Path) {throw 'Guarda primero el libro desde Excel con una ruta elegida.'}
            $book.Save(); $result=@{saved=$book.Saved;workbook=$book.FullName}
        } elseif ($request.operation -eq 'recalculate_workbook') {
            foreach ($s in $book.Worksheets) {try {$s.Calculate()} finally {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($s)}}
            $result=@{recalculated=$true;workbook=$book.FullName}
        } else {
            $sheet = $book.Worksheets.Item([string]$a.sheet)
            $range = $sheet.Range([string]$a.range)
            if ($range.CountLarge -gt 5000) {throw 'Rango demasiado grande.'}
            $before = Range-State $range
            if ($request.operation -eq 'read_range') {$result=$before}
            else {
                if ($sheet.ProtectContents) {throw 'La hoja esta protegida.'}
                if ($before.hash -cne $a.expectedHash) {throw 'El rango cambio desde la lectura. Vuelve a leerlo antes de editar.'}
                    if ($request.operation -eq 'write_range') {
                        for ($r=1; $r -le $range.Rows.Count; $r++) {for ($c=1; $c -le $range.Columns.Count; $c++) {
                            $cell=$range.Cells.Item($r,$c); $value=$a.values[$r-1][$c-1]
                            try {
                                if ($a.mode -eq 'formulas' -and $value -is [string] -and $value.StartsWith('=')) {$cell.Formula=$value}
                                elseif ($value -is [string]) {$cell.Value2="'"+$value}
                                elseif ($null -eq $value) {$cell.ClearContents() | Out-Null}
                                elseif ($value -is [bool]) {$cell.Value2=$value}
                                else {$cell.Value2=[double]$value}
                            } finally {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($cell)}
                        }}
                    } elseif ($request.operation -eq 'format_range') {
                        $style=$a.style
                        if ($null -ne $style.bold) {$range.Font.Bold=$style.bold}
                        if ($style.fill) {$range.Interior.Color=Color-Number $style.fill}
                        if ($style.fontColor) {$range.Font.Color=Color-Number $style.fontColor}
                        if ($style.numberFormat) {$range.NumberFormat=[string]$style.numberFormat}
                        if ($style.autoFit) {$range.Columns.AutoFit() | Out-Null}
                    } else {throw 'Operacion desconocida.'}
                $result=Range-State $range
            }
        }
    }
    $result | ConvertTo-Json -Depth 15 -Compress
} catch { @{error=$_.Exception.Message} | ConvertTo-Json -Compress }
finally {foreach ($obj in @($range,$sheet,$book,$excel)) {if ($null -ne $obj -and [Runtime.InteropServices.Marshal]::IsComObject($obj)) {[void][Runtime.InteropServices.Marshal]::ReleaseComObject($obj)}}}
