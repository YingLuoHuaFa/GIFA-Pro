using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed class ClipboardListener : NativeWindow
{
    [DllImport("user32.dll")]
    private static extern bool AddClipboardFormatListener(IntPtr window);

    [STAThread]
    private static int Main()
    {
        var listener = new ClipboardListener();
        listener.CreateHandle(new CreateParams { Parent = new IntPtr(-3) });
        if (!AddClipboardFormatListener(listener.Handle)) return 1;
        var thread = new System.Threading.Thread(() => {
            Console.ReadLine();
            Application.Exit();
        });
        thread.IsBackground = true;
        thread.Start();
        Application.Run();
        GC.KeepAlive(listener);
        return 0;
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x031D) Console.WriteLine("changed");
        base.WndProc(ref message);
    }
}
